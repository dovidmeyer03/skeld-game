import { normalizeRequest } from "../relay-test/src/contract.js";
import { fitMessages } from "../relay-test/src/prompt.js";
import { handleReply } from "../relay-test/src/turn.js";
import { callModel } from "../relay-test/src/providers.js";
var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// worker.js
var MAX_PLAYERS = 12;
var MAX_MESSAGE_BYTES = 16 * 1024;
var INPUT_LIMIT = 30;
var AI_MAX_BODY = 4096;
var AI_BURST_GAP_MS = 2e3;
var AI_HOURLY_LIMIT = 120;
var AI_ROOM_DAILY_NEURONS = 3e3;
var AI_GLOBAL_DAILY_NEURONS = 8e3;
var AI_RESERVE_NEURONS = 150;
var AI_MAX_INPUT_CHARS = 4e3;
var AI_NEURON_RATES = {
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": { in: 26668e-6, out: 204805e-6 },
  "@cf/meta/llama-3.1-8b-instruct-fp8-fast": { in: 4119e-6, out: 34868e-6 }
};
function attemptNeurons(attempt, inputBytes) {
  const rate = AI_NEURON_RATES[attempt.model];
  if (!rate || /^skipped/.test(attempt.outcome)) return 0;
  const usage = attempt.usage || {};
  const tokensIn = Number.isFinite(usage.prompt_tokens) ? usage.prompt_tokens : usage.input_tokens;
  const tokensOut = Number.isFinite(usage.completion_tokens) ? usage.completion_tokens : usage.output_tokens;
  const outBytes = attempt.outcome === "ok" ? attempt.outBytes || 0 : 0;
  const costIn = (Number.isFinite(tokensIn) ? tokensIn : inputBytes) * rate.in;
  const costOut = (Number.isFinite(tokensOut) ? tokensOut : outBytes) * rate.out;
  return costIn + costOut;
}
__name(attemptNeurons, "attemptNeurons");
function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*"
    }
  });
}
__name(jsonResponse, "jsonResponse");
function roomCode(request) {
  const match = new URL(request.url).pathname.match(/^\/room\/([A-Za-z0-9_-]{6,128})\/(ws|ai)$/);
  return match ? match[1] : null;
}
__name(roomCode, "roomCode");
function clean(value, max) {
  return String(value == null ? "" : value).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}
__name(clean, "clean");
function byteLength(text) {
  return new TextEncoder().encode(text).length;
}
__name(byteLength, "byteLength");
var worker_default = {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type, x-host-token",
          "access-control-max-age": "86400"
        }
      });
    }
    if (url.pathname === "/" || url.pathname === "/health") {
      return jsonResponse({
        ok: true,
        service: "skeld-game-relay",
        websocket: "/room/{roomCode}/ws",
        ai: "/room/{roomCode}/ai"
      });
    }
    const code = roomCode(request);
    if (!code) {
      return jsonResponse({ error: "not_found" }, 404);
    }
    const id = env.GAME_ROOMS.idFromName(code.toUpperCase());
    const stub = env.GAME_ROOMS.get(id);
    if (url.pathname.endsWith("/ai")) {
      if (request.method !== "POST") {
        return jsonResponse({ error: "method_not_allowed" }, 405);
      }
      const length = Number(request.headers.get("content-length") || 0);
      if (length > AI_MAX_BODY) {
        return jsonResponse({ error: "invalid_request" }, 400);
      }
      return stub.fetch(request);
    }
    if (request.headers.get("Upgrade") !== "websocket") {
      return jsonResponse({ error: "websocket_required" }, 426);
    }
    return stub.fetch(request);
  }
};
var BudgetCounter = class {
  static {
    __name(this, "BudgetCounter");
  }
  constructor(state, env) {
    this.state = state;
  }
  dayKey() {
    return (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  }
  async fetch(request) {
    const url = new URL(request.url);
    let amount = 0;
    try {
      amount = Number((await request.json()).amount) || 0;
    } catch (error) {
      return jsonResponse({ error: "invalid_request" }, 400);
    }
    if (url.pathname === "/reserve") {
      return this.state.storage.transaction(async () => {
        let record = await this.state.storage.get("record") || { day: this.dayKey(), used: 0 };
        if (record.day !== this.dayKey()) record = { day: this.dayKey(), used: 0 };
        if (record.used + amount > AI_GLOBAL_DAILY_NEURONS) {
          await this.state.storage.put("record", record);
          return jsonResponse({ ok: false, used: record.used });
        }
        record.used += amount;
        await this.state.storage.put("record", record);
        return jsonResponse({ ok: true, used: record.used });
      });
    }
    if (url.pathname === "/refund") {
      return this.state.storage.transaction(async () => {
        let record = await this.state.storage.get("record") || { day: this.dayKey(), used: 0 };
        if (record.day !== this.dayKey()) record = { day: this.dayKey(), used: 0 };
        record.used = Math.max(0, record.used - amount);
        await this.state.storage.put("record", record);
        return jsonResponse({ ok: true, used: record.used });
      });
    }
    return jsonResponse({ error: "not_found" }, 404);
  }
};
var GameRoom = class {
  static {
    __name(this, "GameRoom");
  }
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sessions = /* @__PURE__ */ new Map();
    this.hostToken = crypto.randomUUID();
    this.clientCounter = 0;
    this.aiLastAt = 0;
    this.aiHourly = [];
    this.aiDay = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    this.aiDayUsed = 0;
  }
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/ai")) {
      return this.handleAi(request);
    }
    if (request.headers.get("Upgrade") !== "websocket") {
      return jsonResponse({ error: "websocket_required" }, 426);
    }
    if (this.sessions.size >= MAX_PLAYERS) {
      return jsonResponse({ error: "room_full" }, 409);
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    const clientId = `p${++this.clientCounter}`;
    this.sessions.set(server, {
      clientId,
      name: null,
      isHost: false,
      joined: false,
      windowStart: Date.now(),
      inputCount: 0
    });
    server.addEventListener("message", (event) => {
      try {
        this.onMessage(server, event.data);
      } catch (error) {
        this.send(server, { type: "error", error: "server_error" });
      }
    });
    server.addEventListener("close", () => this.leave(server));
    server.addEventListener("error", () => this.leave(server));
    this.send(server, {
      type: "welcome",
      clientId,
      room: "connected"
    });
    return new Response(null, { status: 101, webSocket: client });
  }
  async reserveBudget(neurons) {
    const id = this.env.BUDGET.idFromName("global");
    const response = await this.env.BUDGET.get(id).fetch("https://budget/reserve", {
      method: "POST",
      body: JSON.stringify({ amount: neurons })
    });
    return response.json();
  }
  async refundBudget(neurons) {
    const id = this.env.BUDGET.idFromName("global");
    try {
      await this.env.BUDGET.get(id).fetch("https://budget/refund", {
        method: "POST",
        body: JSON.stringify({ amount: neurons })
      });
    } catch (error) {
    }
  }
  async handleAi(request) {
    const token = request.headers.get("x-host-token") || "";
    if (!this.hasHost() || token !== this.hostToken) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
    const now = Date.now();
    if (now - this.aiLastAt < AI_BURST_GAP_MS) {
      return jsonResponse({ error: "rate_limited" }, 429);
    }
    this.aiHourly = this.aiHourly.filter((t) => now - t < 36e5);
    if (this.aiHourly.length >= AI_HOURLY_LIMIT) {
      return jsonResponse({ error: "rate_limited" }, 429);
    }
    const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    if (this.aiDay !== today) {
      this.aiDay = today;
      this.aiDayUsed = 0;
    }
    let raw;
    try {
      raw = await request.text();
    } catch (error) {
      return jsonResponse({ error: "invalid_request" }, 400);
    }
    if (byteLength(raw) > AI_MAX_BODY) {
      return jsonResponse({ error: "invalid_request" }, 400);
    }
    let nreq;
    try {
      const normalized = normalizeRequest(JSON.parse(raw));
      if (!normalized.ok) {
        return jsonResponse({ error: "invalid_request", reason: normalized.reason }, 400);
      }
      nreq = normalized.req;
    } catch (error) {
      return jsonResponse({ error: "invalid_request" }, 400);
    }
    const fit = fitMessages(nreq, AI_MAX_INPUT_CHARS);
    if (!fit.ok) {
      return jsonResponse({ error: "invalid_request", reason: "cannot_fit" }, 400);
    }
    const inputBytes = fit.messages.reduce((n, m) => n + byteLength(m.content), 0);
    const reserve = AI_RESERVE_NEURONS;
    if (this.aiDayUsed + reserve > AI_ROOM_DAILY_NEURONS) {
      return jsonResponse({ error: "ai_quota" }, 429);
    }
    this.aiLastAt = now;
    this.aiHourly.push(now);
    this.aiDayUsed += reserve;
    const global = await this.reserveBudget(reserve);
    if (!global.ok) {
      return jsonResponse({ error: "ai_quota" }, 429);
    }
    let call = null;
    let failure = null;
    try {
      call = await callModel(this.env, fit.messages, { started: now });
    } catch (error) {
      failure = error;
    }
    const attempts = failure ? failure.attempts || [] : call.attempts;
    const spent = Math.min(reserve, Math.ceil(attempts.reduce((n, a) => n + attemptNeurons(a, inputBytes), 0)));
    const refund = reserve - spent;
    if (refund > 0) {
      await this.refundBudget(refund);
      this.aiDayUsed = Math.max(0, this.aiDayUsed - refund);
    }
    const ai = { roomBudgetUsed: Math.round(this.aiDayUsed * 100) / 100, reserved: reserve, spent, refunded: refund };
    if (failure) {
      return jsonResponse({ error: "ai_unavailable", ai }, 502);
    }
    const reply = handleReply(call.raw, nreq);
    const meta = { provider: call.provider, model: call.model, usage: call.usage || null, attempts: call.attempts, latency_ms: Date.now() - now, omitted: fit.omitted, via: reply.via };
    if (!reply.ok && reply.unavailable) {
      return jsonResponse(Object.assign({ unavailable: true, reason: reply.reason, ai }, meta));
    }
    if (!reply.ok) {
      return jsonResponse({ error: "ai_invalid", reason: reply.reason, ai }, 502);
    }
    return jsonResponse(Object.assign({}, reply.turn, { grounding: reply.grounding, ai }, meta));
  }
  onMessage(server, raw) {
    const session = this.sessions.get(server);
    if (!session) return;
    if (typeof raw !== "string" || raw.length > MAX_MESSAGE_BYTES) {
      this.send(server, { type: "error", error: "invalid_message" });
      return;
    }
    let message;
    try {
      message = JSON.parse(raw);
    } catch (error) {
      this.send(server, { type: "error", error: "invalid_json" });
      return;
    }
    if (message.type === "hello") {
      this.join(server, session, message);
      return;
    }
    if (!session.joined) {
      this.send(server, { type: "error", error: "send_hello_first" });
      return;
    }
    if (message.type === "ping") {
      this.send(server, { type: "pong", time: Date.now() });
      return;
    }
    if (session.isHost) {
      this.hostMessage(session, message);
    } else {
      this.playerMessage(session, message);
    }
  }
  join(server, session, message) {
    const wantsHost = message.role === "host";
    if (wantsHost && this.hasHost() && message.hostToken !== this.hostToken) {
      this.send(server, { type: "error", error: "host_already_connected" });
      return;
    }
    session.name = this.cleanName(message.name);
    session.isHost = wantsHost && (this.hasHost() ? message.hostToken === this.hostToken : true);
    session.joined = true;
    this.send(server, {
      type: "joined",
      clientId: session.clientId,
      isHost: session.isHost,
      hostToken: session.isHost ? this.hostToken : void 0,
      players: this.playerList()
    });
    this.broadcastExcept(server, {
      type: "player_joined",
      player: this.publicPlayer(session),
      players: this.playerList()
    });
  }
  hostMessage(session, message) {
    if (message.type === "snapshot" || message.type === "event" || message.type === "chat") {
      if (message.to) {
        const target = this.byClientId(String(message.to));
        if (target) this.send(target, this.tagged(message, session.clientId));
      } else {
        this.broadcastExcept(null, this.tagged(message, session.clientId));
      }
      return;
    }
    this.send(this.byClientId(session.clientId), { type: "error", error: "unsupported_host_message" });
  }
  playerMessage(session, message) {
    if (message.type !== "input" && message.type !== "event" && message.type !== "chat") {
      this.send(this.byClientId(session.clientId), { type: "error", error: "unsupported_player_message" });
      return;
    }
    const now = Date.now();
    if (now - session.windowStart >= 1e3) {
      session.windowStart = now;
      session.inputCount = 0;
    }
    if (message.type === "input") {
      session.inputCount += 1;
      if (session.inputCount > INPUT_LIMIT) {
        this.send(this.byClientId(session.clientId), { type: "error", error: "rate_limited" });
        return;
      }
    }
    const host = this.hostSocket();
    if (host) this.send(host, this.tagged(message, session.clientId));
    else this.send(this.byClientId(session.clientId), { type: "room_closed", reason: "host_left" });
  }
  tagged(message, from) {
    return {
      type: message.type,
      from,
      to: message.to,
      name: this.sessions.get(this.byClientId(from))?.name,
      data: message.data,
      seq: message.seq
    };
  }
  leave(server) {
    const session = this.sessions.get(server);
    if (!session) return;
    this.sessions.delete(server);
    if (session.isHost) {
      this.broadcastExcept(server, { type: "room_closed", reason: "host_left" });
      for (const socket of this.sessions.keys()) {
        try {
          socket.close(1e3, "host_left");
        } catch (error) {
        }
      }
      this.sessions.clear();
      this.hostToken = crypto.randomUUID();
      return;
    }
    this.broadcastExcept(server, {
      type: "player_left",
      clientId: session.clientId,
      players: this.playerList()
    });
  }
  hasHost() {
    for (const session of this.sessions.values()) {
      if (session.joined && session.isHost) return true;
    }
    return false;
  }
  hostSocket() {
    for (const [socket, session] of this.sessions.entries()) {
      if (session.joined && session.isHost) return socket;
    }
    return null;
  }
  byClientId(clientId) {
    for (const [socket, session] of this.sessions.entries()) {
      if (session.clientId === clientId) return socket;
    }
    return null;
  }
  publicPlayer(session) {
    return { clientId: session.clientId, name: session.name, isHost: session.isHost };
  }
  playerList() {
    return Array.from(this.sessions.values()).filter((session) => session.joined).map((session) => this.publicPlayer(session));
  }
  cleanName(value) {
    return String(value || "Player").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 24) || "Player";
  }
  send(socket, data) {
    if (!socket) return;
    try {
      socket.send(JSON.stringify(data));
    } catch (error) {
    }
  }
  broadcastExcept(except, data) {
    for (const socket of this.sessions.keys()) {
      if (socket !== except) this.send(socket, data);
    }
  }
};
export {
  BudgetCounter,
  GameRoom,
  worker_default as default
};
//# sourceMappingURL=worker.js.map
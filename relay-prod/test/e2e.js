// Offline end-to-end tests for the ported production worker (relay-prod/worker.js). Run: node relay-prod/test/e2e.js
// Drives the real exported fetch -> GameRoom.fetch -> handleAi with in-memory Durable Object stubs (GameRoom, the real
// BudgetCounter class) and a stub env.AI. globalThis.fetch is blocked: no network, no provider, no Cloudflare API.
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import worker, { GameRoom, BudgetCounter } from '../worker.js';
import { normalizeRequest } from '../../relay-test/src/contract.js';
import { fitMessages, dryReply } from '../../relay-test/src/prompt.js';

globalThis.fetch = async u => { throw new Error('NETWORK BLOCKED in offline tests: ' + u); };
const BASELINE_COMMIT = '5b44cfe'; // relay-prod/worker.js verbatim (sha256 f169a741...)
const M70 = '@cf/meta/llama-3.3-70b-instruct-fp8-fast', M8 = '@cf/meta/llama-3.1-8b-instruct-fp8-fast';
const R = { [M70]: { in: 26668e-6, out: 204805e-6 }, [M8]: { in: 4119e-6, out: 34868e-6 } };
let fail = 0, total = 0;
const check = (n, ok, info) => { total++; if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} | ${n}${info ? ' | ' + info : ''}`); };

// ---- in-memory Durable Objects
function storage() { const m = new Map(); return { get: async k => m.get(k), put: async (k, v) => { m.set(k, v); }, transaction: async fn => fn() }; }
function namespace(make) { const objs = new Map(); return { idFromName: n => n, get: id => { if (!objs.has(id)) objs.set(id, make()); const o = objs.get(id); return { fetch: (u, init) => o.fetch(u instanceof Request ? u : new Request(u, init)), _obj: o }; } }; }
function makeEnv(aiRun) {
  const env = { AI: { run: aiRun } };
  env.BUDGET = namespace(() => new BudgetCounter({ storage: storage() }, env));
  env.GAME_ROOMS = namespace(() => { const r = new GameRoom({ storage: storage() }, env); r.sessions.set({ send() {} }, { clientId: 'p1', name: 'Host', isHost: true, joined: true }); return r; });
  return env;
}
const room = (env, code = 'TESTROOM1') => env.GAME_ROOMS.get(code.toUpperCase())._obj;
const budgetUsed = async env => { const b = env.BUDGET.get('global')._obj; const r = await b.state.storage.get('record'); return r ? r.used : 0; };
async function post(env, body, opts = {}) {
  const code = opts.code || 'TESTROOM1', r = room(env, code); if (!opts.keepBurst) r.aiLastAt = 0;
  const headers = { 'content-type': 'application/json' }; if (opts.token !== null) headers['x-host-token'] = opts.token || r.hostToken;
  const res = await worker.fetch(new Request(`https://relay/room/${code}/ai`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }), env);
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch (_) { json = null; }
  return { status: res.status, json, text };
}
const goodAI = (usage, capture) => async (model, input) => { if (capture) capture.push({ model, input }); const req = normalizeRequest(JSON.parse(currentBody)).req; return { response: dryReply(req), usage }; };
let currentBody = '';
const fx = readdirSync(new URL('../../relay-test/test/payloads/', import.meta.url)).filter(f => f.endsWith('.json')).map(f => ({ f, body: JSON.stringify(JSON.parse(readFileSync(new URL('../../relay-test/test/payloads/' + f, import.meta.url), 'utf8'))) })); // compact, as the live client sends it (fixture files are pretty-printed)
const inputBytes = body => fitMessages(normalizeRequest(JSON.parse(body)).req, 4000).messages.reduce((n, m) => n + Buffer.byteLength(m.content), 0);

// 1. the 9 real fixtures: valid turns, exact response shape the live client needs
{
  const env = makeEnv(goodAI({ prompt_tokens: 500, completion_tokens: 60, total_tokens: 560 }));
  let ok = 0;
  for (const { f, body } of fx) {
    currentBody = body; const r = await post(env, body);
    const j = r.json || {};
    const shape = r.status === 200 && typeof j.say === 'string' && (j.vote === null || typeof j.vote === 'string') && typeof j.beliefs === 'object' && 'act' in j && j.ai && Number.isFinite(j.ai.roomBudgetUsed);
    if (shape) ok++; else console.log('   ', f, r.status, r.text.slice(0, 200));
  }
  check('9 real fixtures -> 200 with say/vote/beliefs/act/ai.roomBudgetUsed', ok === fx.length, `${ok}/${fx.length}; bodies ${Math.min(...fx.map(x => Buffer.byteLength(x.body)))}-${Math.max(...fx.map(x => Buffer.byteLength(x.body)))} bytes (cap 4096)`);
}

// 2. garbage model output -> 502 ai_invalid, never the model's raw text
{
  const env = makeEnv(async () => ({ response: 'SECRET-RAW-TEXT here is no json at all', usage: { prompt_tokens: 400, completion_tokens: 20 } }));
  currentBody = fx[0].body; const r = await post(env, fx[0].body);
  check('garbage model output -> 502 ai_invalid, raw text not returned', r.status === 502 && r.json.error === 'ai_invalid' && !r.text.includes('SECRET-RAW-TEXT'), `${r.status} ${r.json && r.json.error} ${r.json && r.json.reason}`);
  const env2 = makeEnv(async () => ({ response: { say: 'x', vote: 'NotAPlayer', beliefs: {}, plan: '', act: null } }));
  const r2 = await post(env2, fx[0].body);
  check('schema-invalid turn (invented vote) -> 502 ai_invalid', r2.status === 502 && r2.json.error === 'ai_invalid' && r2.json.reason === 'schema:vote', `${r2.status} ${r2.json.reason}`);
  const env3 = makeEnv(async () => ({ response: { say: '', vote: null, beliefs: {}, plan: '', act: null } }));
  const r3 = await post(env3, fx.find(x => x.f === 'v1_witness.json').body);
  check('passive turn in discussion -> 200 {unavailable:true} without say (client falls back)', r3.status === 200 && r3.json.unavailable === true && !('say' in r3.json) && r3.json.ai, `${r3.status} ${r3.json.reason}`);
}

// 3. budget: reserve 150, per-attempt actuals, refunds per model
const body = fx.find(x => x.f === 'v1_witness.json').body, inB = inputBytes(body);
{
  currentBody = body;
  // 70B answers with usage
  const env = makeEnv(goodAI({ prompt_tokens: 500, completion_tokens: 60 }));
  const r = await post(env, body), want = Math.ceil(500 * R[M70].in + 60 * R[M70].out);
  check('70B with usage: spent = ceil(usage x 70B rates), refund = 150 - spent; room and global agree', r.json.model === M70 && r.json.ai.reserved === 150 && r.json.ai.spent === want && r.json.ai.refunded === 150 - want && r.json.ai.roomBudgetUsed === want && await budgetUsed(env) === want, `spent ${r.json.ai.spent} (expected ${want}), global ${await budgetUsed(env)}`);
  // 70B errors (no usage) -> 8B answers with usage: input-only for 70B + 8B usage
  const env2 = makeEnv(async (m, i) => { if (m === M70) throw new Error('capacity'); return goodAI({ prompt_tokens: 480, completion_tokens: 55 })(m, i); });
  const r2 = await post(env2, body), want2 = Math.ceil(inB * R[M70].in + 480 * R[M8].in + 55 * R[M8].out);
  check('70B error -> 8B fallback: spent = 70B input (bytes) + 8B usage, both at their own rates', r2.status === 200 && r2.json.model === M8 && r2.json.ai.spent === want2 && await budgetUsed(env2) === want2, `spent ${r2.json.ai.spent} (expected ${want2}; input ${inB} bytes)`);
  // 70B answers without usage: byte estimate at 70B rates, rounded up
  const env3 = makeEnv(async () => ({ response: JSON.stringify({ say: 'I saw White kill Red in Med Lab.', vote: null, beliefs: {}, plan: 'x', act: null }) }));
  const out3 = Buffer.byteLength(JSON.stringify({ say: 'I saw White kill Red in Med Lab.', vote: null, beliefs: {}, plan: 'x', act: null }));
  const r3 = await post(env3, body), want3 = Math.min(150, Math.ceil(inB * R[M70].in + out3 * R[M70].out));
  check('70B without usage: byte estimate at 70B rates, rounded up, capped at the reserve', r3.status === 200 && r3.json.ai.spent === want3 && r3.json.ai.refunded === 150 - want3, `spent ${r3.json.ai.spent} (expected ${want3})`);
  // provider error on both: input cost only, rest refunded, 502 ai_unavailable
  const env4 = makeEnv(async () => { throw new Error('down'); });
  const r4 = await post(env4, body), want4 = Math.ceil(inB * R[M70].in + inB * R[M8].in);
  check('provider error (70B and 8B) -> 502 ai_unavailable; spent = input cost only, rest refunded', r4.status === 502 && r4.json.error === 'ai_unavailable' && r4.json.ai.spent === want4 && r4.json.ai.refunded === 150 - want4 && await budgetUsed(env4) === want4, `spent ${r4.json.ai.spent} (expected ${want4})`);
  // timeout -> ai_unavailable too
  const env5 = makeEnv(async () => { throw new Error('timeout'); });
  const r5 = await post(env5, body);
  check('timeout -> 502 ai_unavailable', r5.status === 502 && r5.json.error === 'ai_unavailable', `${r5.status} ${r5.json.error}`);
  // usage reported on an errored/empty attempt is used for that attempt
  const env6 = makeEnv(async (m, i) => m === M70 ? { response: '', usage: { prompt_tokens: 700, completion_tokens: 0 } } : goodAI({ prompt_tokens: 480, completion_tokens: 55 })(m, i));
  const r6 = await post(env6, body), want6 = Math.ceil(700 * R[M70].in + 480 * R[M8].in + 55 * R[M8].out);
  check('70B empty reply with usage -> its usage counted, then 8B', r6.status === 200 && r6.json.ai.spent === want6, `spent ${r6.json.ai.spent} (expected ${want6})`);
  // huge usage: spent capped at reserve, refund 0, never negative
  const env7 = makeEnv(goodAI({ prompt_tokens: 3000, completion_tokens: 900 }));
  const r7 = await post(env7, body);
  check('usage above the reserve: spent capped at 150, refund 0 (never negative)', r7.json.ai.spent === 150 && r7.json.ai.refunded === 0 && await budgetUsed(env7) === 150, `spent ${r7.json.ai.spent} refunded ${r7.json.ai.refunded}`);
}

// 4. quotas: room cap 3000, global cap 8000
{
  currentBody = body;
  const env = makeEnv(goodAI({ prompt_tokens: 500, completion_tokens: 60 }));
  room(env).aiDayUsed = 3000 - 149;
  const r = await post(env, body);
  check('room cap: aiDayUsed + 150 > 3000 -> 429 ai_quota', r.status === 429 && r.json.error === 'ai_quota', `${r.status} ${r.json.error}`);
  room(env).aiDayUsed = 3000 - 150; const r1 = await post(env, body);
  check('room cap: exactly 3000 still allowed', r1.status === 200, `${r1.status}`);
  const env2 = makeEnv(goodAI({ prompt_tokens: 500, completion_tokens: 60 }));
  const b = env2.BUDGET.get('global')._obj; await b.state.storage.put('record', { day: new Date().toISOString().slice(0, 10), used: 8000 - 149 });
  const r2 = await post(env2, body);
  check('global cap: used + 150 > 8000 -> 429 ai_quota', r2.status === 429 && r2.json.error === 'ai_quota', `${r2.status} ${r2.json.error}`);
}

// 5. rate limits, auth, invalid requests
{
  currentBody = body;
  const env = makeEnv(goodAI({ prompt_tokens: 500, completion_tokens: 60 }));
  const a = await post(env, body), b2 = await post(env, body, { keepBurst: true });
  check('burst gap 2 s: back-to-back -> 429 rate_limited', a.status === 200 && b2.status === 429 && b2.json.error === 'rate_limited', `${a.status} then ${b2.status} ${b2.json.error}`);
  room(env).aiHourly = Array(120).fill(Date.now());
  const h = await post(env, body);
  check('120/hour: -> 429 rate_limited', h.status === 429 && h.json.error === 'rate_limited');
  const env2 = makeEnv(goodAI({}));
  const u1 = await post(env2, body, { token: null }), u2 = await post(env2, body, { token: 'wrong' });
  room(env2, 'NOHOST01').sessions.clear(); const u3 = await post(env2, body, { code: 'NOHOST01', token: 'x' });
  check('no token / wrong token / no host -> 401 unauthorized', [u1, u2, u3].every(r => r.status === 401 && r.json.error === 'unauthorized'), [u1, u2, u3].map(r => r.status).join(','));
  const bad = await post(env2, '{not json'), noid = await post(env2, { botId: 3, meeting: { phase: 'discussion' }, memories: [], chat: [], targets: ['Red'] });
  const big = await post(env2, 'x'.repeat(4097));
  check('bad JSON / no identity / body > 4096 bytes -> 400 invalid_request', [bad, noid, big].every(r => r.status === 400 && r.json.error === 'invalid_request'), [bad, noid, big].map(r => r.status + ' ' + (r.json.reason || '')).join(', '));
}

// 6. responsiveness probes survive fitting into the model input (the run-2 fix)
{
  const req = JSON.parse(body); const name = req.botId;
  req.chat = req.chat.concat([{ speaker: 'Red', text: `${name}, why were you following me?` }, { speaker: 'Blue', text: `${name}, nice outfit by the way.` }]);
  const b = JSON.stringify(req); currentBody = b; const cap = [];
  const env = makeEnv(goodAI({ prompt_tokens: 500, completion_tokens: 60 }, cap));
  const r = await post(env, b), userMsg = cap[0] ? cap[0].input.messages[1].content : '';
  check('direct question + off-topic compliment to the bot both reach the model input', r.status === 200 && userMsg.includes(`${name}, why were you following me?`) && userMsg.includes(`${name}, nice outfit by the way.`) && cap[0].input.max_tokens === 400 && cap[0].model === M70, `${Buffer.byteLength(b)} bytes`);
}

// 7. everything outside the AI pipeline is byte-identical to the baseline
{
  let base = null; try { base = execFileSync('git', ['show', BASELINE_COMMIT + ':relay-prod/worker.js'], { maxBuffer: 1 << 24 }).toString(); } catch (_) {}
  if (!base) check('baseline available for the byte-identity check', false, 'git show ' + BASELINE_COMMIT + ' failed');
  else {
    const port = readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
    const between = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i + a.length); return i < 0 || j < 0 ? null : s.slice(i, j); };
    const blocks = {
      'helpers + worker fetch (routes, CORS, health, body cap)': between(base, 'function jsonResponse(', 'var BudgetCounter = class {'),
      'BudgetCounter class': between(base, 'var BudgetCounter = class {', 'var GameRoom = class {'),
      'GameRoom constructor + fetch + websocket setup': between(base, 'var GameRoom = class {', '  validateAiBody(body) {'),
      'reserveBudget + refundBudget': between(base, '  async reserveBudget(neurons) {', '  async handleAi(request) {'),
      'handleAi: auth, rate limits, day rollover, body cap': between(base, '  async handleAi(request) {', '    let data;'),
      'websocket messaging, host/player relay, leave, helpers, exports': base.slice(base.indexOf('  onMessage(server, raw) {'))
    };
    for (const [n, blk] of Object.entries(blocks)) check('byte-identical to baseline: ' + n, !!blk && port.includes(blk), blk ? blk.length + ' chars' : 'marker missing');
    const consts = ['var MAX_PLAYERS = 12;', 'var MAX_MESSAGE_BYTES = 16 * 1024;', 'var INPUT_LIMIT = 30;', 'var AI_MAX_BODY = 4096;', 'var AI_BURST_GAP_MS = 2e3;', 'var AI_HOURLY_LIMIT = 120;', 'var AI_GLOBAL_DAILY_NEURONS = 8e3;'];
    check('unchanged constants kept (players, message size, input limit, body 4096, burst, hourly, global 8000)', consts.every(c => port.includes(c)));
    check('budget constants changed exactly: reserve 150, room 3000', port.includes('var AI_RESERVE_NEURONS = 150;') && port.includes('var AI_ROOM_DAILY_NEURONS = 3e3;') && !port.includes('AI_RESERVE_NEURONS = 40') && !port.includes('AI_ROOM_DAILY_NEURONS = 1500'));
  }
}

// 8. non-AI routes still answer as before
{
  const env = makeEnv(goodAI({}));
  const hres = await worker.fetch(new Request('https://relay/health'), env), hj = await hres.json();
  const opt = await worker.fetch(new Request('https://relay/room/TESTROOM1/ai', { method: 'OPTIONS' }), env);
  const nf = await worker.fetch(new Request('https://relay/nope'), env), get = await worker.fetch(new Request('https://relay/room/TESTROOM1/ai'), env);
  check('health 200, OPTIONS CORS, unknown 404, GET /ai 405', hres.status === 200 && hj.service === 'skeld-game-relay' && opt.headers.get('access-control-allow-headers') === 'content-type, x-host-token' && nf.status === 404 && get.status === 405);
}

console.log(`\n${total - fail}/${total} checks passed`);
process.exit(fail ? 1 : 0);

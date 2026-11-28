// 5-call smoke test: 5 realistic meetings built by the game's REAL aiBody + packBody (branch packbody-omit-marker,
// loaded in headless Chromium with all page network blocked), sent to the worker.
//
//   node test/smoke_live.js            OFFLINE rehearsal (default): worker fetch handler with stubs, DRYRUN, no network.
//                                      Proves all 5 requests are accepted (no 400/413) before any real call is spent.
//   WORKER_URL=https://<worker>.workers.dev TEST_KEY=... HOST_TOKEN=... node test/smoke_live.js --live
//                                      LIVE: exactly 5 sequential POSTs to <WORKER_URL>/room/TESTAI1/ai (worker deployed
//                                      with DRYRUN=0). Prints each reply as returned (say, vote, beliefs, plan, act,
//                                      provider, model, attempts, grounding, omitted). Stops at the first 429.
// Secrets are read from the environment only and never printed.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeEnv, post } from './worker_e2e.js';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const LIVE = process.argv.includes('--live');

function scenariosInPage() {
  const out = {};
  const base = () => { __K.newGame({ imp: false }); const G = __K.G; G.mode = 'play'; G.t = 600; G.lastMeetT = 400; G.round = 2; const A = G.agents; for (const a of A) a.imp = false; return { G, A }; };
  const say = (G, who, text) => { const M = G.M; M.shown = M.lines.length; __K.playerSay(text, who); M.lines.length = M.shown; }; // the game's chat path (records claims)
  const raw = (G, who, text) => { G.M.lines.push({ who: who.id, text }); G.M.shown = G.M.lines.length; };
  const sight = (bot, list, t0, t1) => { for (let t = t0; t < t1; t += 0.35) bot.snaps.push({ t, room: 'x', seen: list }); };
  // 1) crewmate witnessed a kill
  { const { G, A } = base(); const bot = A[2], k = A[4]; k.imp = true; A[7].imp = true; A[6].alive = false;
    bot.witness.push({ killer: k.id, victim: A[6].id, t: 580, room: 'Med Lab' }); sight(bot, [[A[5].id, 'Records']], 520, 530);
    __K.callMeeting('body', A[3], { id: 6, x: 0, y: 0 }); const M = G.M; M.phase = 'discuss';
    raw(G, A[3], `I found ${A[6].name} in Med Lab. Who was nearby?`); raw(G, k, 'I was doing tasks in Reactor Core the whole time.');
    out.witnessed_kill = __K.aiBody(bot, M); }
  // 2) crewmate saw someone come out of a vent
  { const { G, A } = base(); const bot = A[2], v = A[5]; v.imp = true; A[8].imp = true; A[6].alive = false;
    bot.ventSaw.push({ id: v.id, t: 560, room: 'Cargo Bay' }); sight(bot, [[v.id, 'Cargo Bay']], 559, 562);
    __K.callMeeting('body', A[1], { id: 6, x: 0, y: 0 }); const M = G.M; M.phase = 'discuss';
    raw(G, A[1], `${A[6].name} was in Hydroponics. Anyone see anything?`); raw(G, v, 'I was in Records, no idea.');
    out.vent_sighting = __K.aiBody(bot, M); }
  // 3) crewmate falsely accused (it watched a visual task, it is crew)
  { const { G, A } = base(); const bot = A[3], acc = A[4]; acc.imp = true; A[9].imp = true; A[6].alive = false;
    bot.visual.push({ id: A[8].id, t: 550, type: 'scan', room: 'Med Lab' }); sight(bot, [[A[8].id, 'Med Lab']], 545, 556);
    __K.callMeeting('body', acc, { id: 6, x: 0, y: 0 }); const M = G.M; M.phase = 'discuss';
    say(G, acc, `${bot.name} is sus, I saw ${bot.name} near the body in Observatory.`); raw(G, A[1], `${bot.name}, where were you?`);
    out.false_accusation = __K.aiBody(bot, M); }
  // 4) saboteur deflecting right after its own kill
  { const { G, A } = base(); const bot = A[4]; bot.imp = true; A[7].imp = true; A[6].alive = false;
    __K.callMeeting('body', A[2], { id: 6, x: 0, y: 0 }); const M = G.M; M.phase = 'discuss'; M.alibi[bot.id] = ['Shield Room'];
    raw(G, A[2], `I found ${A[6].name} in Observatory. ${bot.name}, you were heading that way.`); raw(G, A[9], `${bot.name}, where were you?`);
    out.saboteur_deflect = __K.aiBody(bot, M); }
  // 5) voting tiebreaker: two players accused, the bot's own sighting matters
  { const { G, A } = base(); const bot = A[2]; A[5].imp = true; A[8].imp = true; A[6].alive = false;
    sight(bot, [[A[5].id, 'Observatory']], 585, 592);
    __K.callMeeting('body', A[1], { id: 6, x: 0, y: 0 }); const M = G.M; M.phase = 'discuss';
    say(G, A[1], `${A[5].name} is sus, they were near Observatory.`); say(G, A[3], `${A[9].name} is sus, I saw them near the vent.`);
    raw(G, A[5], 'I was in Records.'); raw(G, A[9], 'I was in Cargo Bay doing wires.');
    M.phase = 'vote'; M.votes[A[1].id] = A[5].id; M.votes[A[3].id] = A[9].id;
    out.voting_tiebreak = __K.aiBody(bot, M); }
  return out;
}

const tmp = mkdtempSync(join(tmpdir(), 'smoke-'));
const game = process.env.GAME || (() => { const f = join(tmp, 'game.html'); writeFileSync(f, execFileSync('git', ['show', 'packbody-omit-marker:index.html'], { maxBuffer: 1 << 26 })); return f; })();
const browser = await chromium.launch();
const ctx = await browser.newContext(); await ctx.route(/^(?!file:)/, r => r.abort());
const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message));
await pg.goto('file://' + game); await pg.waitForTimeout(300);
const bodies = await pg.evaluate(scenariosInPage);
await browser.close();
if (errs.length) { console.log('game page errors:', errs); process.exit(1); }

let bad = 0;
if (!LIVE) {
  const { blockNetwork } = await import('./providers.js'); blockNetwork();
  for (const [name, body] of Object.entries(bodies)) {
    const r = await post(makeEnv(), body); const j = r.json;
    if (r.status !== 200 || j.unavailable) bad++;
    console.log(`OFFLINE ${name}: ${r.status} ${Buffer.byteLength(body)} bytes | phase ${JSON.parse(body).meeting.phase} | bot ${JSON.parse(body).botId} | omitted ${JSON.stringify(j.omitted || {})} | dry-run say: ${JSON.stringify(j.say)}`);
  }
  console.log(bad ? `\n${bad} scenario(s) would not reach the model` : '\nall 5 scenarios accepted offline; ready for --live');
  process.exit(bad ? 1 : 0);
}

const { WORKER_URL, TEST_KEY, HOST_TOKEN } = process.env;
if (!WORKER_URL || !TEST_KEY || !HOST_TOKEN) { console.log('--live needs WORKER_URL, TEST_KEY and HOST_TOKEN in the environment'); process.exit(2); }
let n = 0;
for (const [name, body] of Object.entries(bodies)) {
  if (n++ >= 5) break;
  const res = await fetch(WORKER_URL.replace(/\/$/, '') + '/room/TESTAI1/ai', { method: 'POST', headers: { 'content-type': 'application/json', 'X-Test-Key': TEST_KEY, 'X-Host-Token': HOST_TOKEN }, body });
  const text = await res.text();
  console.log(`\n=== LIVE ${n}/5 ${name} (bot ${JSON.parse(body).botId}, ${JSON.parse(body).meeting.phase}) -> HTTP ${res.status}\n${text}`);
  if (res.status === 429) { console.log('budget exhausted; stopping'); break; }
}

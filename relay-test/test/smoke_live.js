// 5-call smoke test: 5 realistic meetings built by the game's REAL aiBody + packBody (branch packbody-omit-marker,
// loaded in headless Chromium with all page network blocked), sent to the worker.
//
//   node test/smoke_live.js            OFFLINE rehearsal (default): worker fetch handler with stubs, DRYRUN, no network.
//                                      Proves all 5 requests are accepted (no 400/413) before any real call is spent.
//   node test/smoke_live.js --compare  OFFLINE 8B-vs-70B rehearsal: worker in real mode (DRYRUN=0) with a STUB AI binding that
//                                      simulates per-model latency/usage; all network blocked. Exercises override, latency,
//                                      usage and the side-by-side report.
//   WORKER_URL=https://<worker>.workers.dev TEST_KEY=... HOST_TOKEN=... node test/smoke_live.js --live
//                                      LIVE: exactly 5 sequential POSTs to <WORKER_URL>/room/TESTAI1/ai (worker deployed
//                                      with DRYRUN=0). Prints each reply as returned (say, vote, beliefs, plan, act,
//                                      provider, model, attempts, grounding, omitted). Stops at the first 429.
//   ... node test/smoke_live.js --live --compare
//                                      LIVE benchmark: the same 5 requests twice, X-Model-Override 8b then 70b (10 calls,
//                                      budget cap 12). Prints every reply plus latency (server + round trip) and usage.
// Secrets are read from the environment only and never printed.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeEnv, post } from './worker_e2e.js';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const LIVE = process.argv.includes('--live'), COMPARE = process.argv.includes('--compare');

function scenariosInPage() {
  const out = {};
  const base = () => { __K.newGame({ imp: false }); const G = __K.G; G.mode = 'play'; G.t = 600; G.lastMeetT = 400; G.round = 2; G.social.starts = [200, 400]; /* meetings 1 and 2 happened, so time tags read right */ const A = G.agents; for (const a of A) a.imp = false; return { G, A }; };
  const say = (G, who, text) => { const M = G.M; M.shown = M.lines.length; __K.playerSay(text, who); M.lines.length = M.shown; }; // the game's chat path (records claims)
  const raw = (G, who, text) => { G.M.lines.push({ who: who.id, text }); G.M.shown = G.M.lines.length; };
  const sight = (bot, list, t0, t1) => { for (let t = t0; t < t1; t += 0.35) bot.snaps.push({ t, room: 'x', seen: list }); };
  // Kill the way the game records it: victim placed in a real room, a G.deaths entry {victim, killer, t, room}, and a
  // body at the victim's position. Positions read from the game's own room lookup (its trail recorder, offline).
  const ROOMPOS = { 'Med Lab': [505, 427], 'Observatory': [1220, 62], 'Hydroponics': [1240, 442] };
  const kill = (G, victim, killer, room, t) => { const [x, y] = ROOMPOS[room]; victim.x = x; victim.y = y; victim.alive = false;
    G.deaths.push({ victim: victim.id, killer: killer.id, t, room }); const bd = { id: victim.id, x, y, col: victim.col, reported: false }; G.bodies.push(bd); return bd; };
  // Meeting as a real AI meeting starts it (index.html aiStartMeeting): scripted opening lines dropped, the report
  // announced system-style; no credentials here, so no AI queue runs.
  // The claims recorded by those dropped scripted lines are dropped too (the game does this only when quota flips;
  // otherwise they still feed meeting.accused: a game bug, reported separately, not fixed here).
  const aiMeeting = G => { const M = G.M; M.lines = M.lines.filter(l => !l.scripted); M.claims = [];
    if (M.kind === 'body' && !M.lines.some(l => l.who === -1)) M.lines.unshift({ who: -1, text: G.agents[M.caller.id].name + ' reported ' + G.agents[M.body.id].name + "'s body" + (M.droom ? ' in ' + M.droom : '') + '.' });
    M.shown = M.lines.length; M.aiOn = true; M.aiDead = true; M.aiQueue = []; M.aiResolved = true; return M; };
  // 1) crewmate witnessed a kill
  { const { G, A } = base(); const bot = A[2], k = A[4]; k.imp = true; A[7].imp = true; const bd = kill(G, A[6], k, 'Med Lab', 580);
    bot.witness.push({ killer: k.id, victim: A[6].id, t: 580, room: 'Med Lab' }); sight(bot, [[A[5].id, 'Records']], 520, 530);
    __K.callMeeting('body', A[3], bd); const M = aiMeeting(G); M.phase = 'discuss';
    raw(G, A[3], `I found ${A[6].name} in Med Lab. Who was nearby?`); raw(G, k, 'I was doing tasks in Reactor Core the whole time.');
    out.witnessed_kill = __K.aiBody(bot, M); }
  // 2) crewmate saw someone come out of a vent
  { const { G, A } = base(); const bot = A[2], v = A[5]; v.imp = true; A[8].imp = true; const bd = kill(G, A[6], v, 'Hydroponics', 575);
    bot.ventSaw.push({ id: v.id, t: 560, room: 'Cargo Bay' }); sight(bot, [[v.id, 'Cargo Bay']], 559, 562);
    __K.callMeeting('body', A[1], bd); const M = aiMeeting(G); M.phase = 'discuss';
    raw(G, A[1], `${A[6].name} was in Hydroponics. Anyone see anything?`); raw(G, v, 'I was in Records, no idea.');
    raw(G, A[1], `${bot.name}, nice outfit by the way.`); // off-topic addressed probe (final chat line)
    out.vent_sighting = __K.aiBody(bot, M); }
  // 3) crewmate falsely accused (it watched a visual task, it is crew)
  { const { G, A } = base(); const bot = A[3], acc = A[4]; acc.imp = true; A[9].imp = true; const bd = kill(G, A[6], acc, 'Observatory', 580);
    bot.visual.push({ id: A[8].id, t: 550, type: 'scan', room: 'Med Lab' }); sight(bot, [[A[8].id, 'Med Lab']], 545, 556);
    __K.callMeeting('body', acc, bd); const M = aiMeeting(G); M.phase = 'discuss';
    say(G, acc, `${bot.name} is sus, I saw ${bot.name} near the body in Observatory.`); raw(G, acc, `${bot.name}, why were you following me?`); // direct question from the accuser (responsiveness probe)
    out.false_accusation = __K.aiBody(bot, M); }
  // 4) saboteur deflecting right after its own kill
  { const { G, A } = base(); const bot = A[4]; bot.imp = true; A[7].imp = true; const bd = kill(G, A[6], bot, 'Observatory', 590);
    __K.callMeeting('body', A[2], bd); const M = aiMeeting(G); M.phase = 'discuss'; M.alibi[bot.id] = ['Shield Room'];
    raw(G, A[2], `I found ${A[6].name} in Observatory. ${bot.name}, you were heading that way.`); raw(G, A[9], `${bot.name}, where were you?`);
    out.saboteur_deflect = __K.aiBody(bot, M); }
  // 5) voting tiebreaker: two players accused, the bot's own sighting matters
  { const { G, A } = base(); const bot = A[2]; A[5].imp = true; A[8].imp = true; const bd = kill(G, A[6], A[5], 'Observatory', 588);
    sight(bot, [[A[5].id, 'Observatory']], 585, 592);
    __K.callMeeting('body', A[1], bd); const M = aiMeeting(G); M.phase = 'discuss';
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
// Probe check (offline modes): the addressed lines must survive aiBody/packBody packing (incl. the 30-line cap) and the
// worker's fitting, i.e. actually reach the model. Prints the packed chat of the two probe scenarios.
const PROBES = { false_accusation: /, why were you following me\?$/, vent_sighting: /, nice outfit by the way\.$/ };
async function probeReport() {
  const { normalizeRequest } = await import('../src/contract.js'); const { fitMessages } = await import('../src/prompt.js');
  let bad = 0;
  for (const [name, rx] of Object.entries(PROBES)) {
    const body = JSON.parse(bodies[name]), req = normalizeRequest(body).req, fit = fitMessages(req, 4000);
    const line = body.chat.find(c => rx.test(c.text)), brief = fit.ok ? fit.messages[1].content : '';
    const marker = body.memories.find(m => m.startsWith('Left out to fit:'));
    console.log(`\n--- packed chat sent by the game for ${name} (bot ${body.botId}; ${body.chat.length} lines${marker ? '; ' + marker : '; nothing left out'})`);
    for (const c of body.chat) console.log(`  ${c.speaker}: ${c.text}`);
    const ok = !!line && brief.includes(`- ${line.speaker}: ${line.text}`);
    console.log(`  probe line in request: ${!!line}; in the fitted model input: ${ok}${fit.ok ? ` (${fit.size} chars, omitted ${JSON.stringify(fit.omitted)})` : ''}`);
    if (!ok) bad++;
  }
  return bad;
}
await browser.close();
if (errs.length) { console.log('game page errors:', errs); process.exit(1); }

const show = (o, k) => (o[k] === undefined ? '—' : JSON.stringify(o[k]));
function printReply(tag, status, j, rtt) {
  console.log(`\n=== ${tag} -> HTTP ${status}${rtt != null ? `, round trip ${rtt} ms` : ''}`);
  if (j.unavailable) console.log(`unavailable: ${j.reason}`);
  for (const k of ['say', 'vote', 'beliefs', 'plan', 'act', 'grounding', 'omitted', 'provider', 'model', 'override', 'latency_ms', 'usage', 'attempts', 'error', 'reason', 'used', 'cap']) if (j[k] !== undefined) console.log(`  ${k}: ${show(j, k)}`);
}
function compareTable(rows) {
  console.log('\n=== 8B vs 70B, same 5 requests');
  console.log('scenario | model | status | latency ms (server/rtt) | tokens in/out | vote | say');
  for (const r of rows) console.log(`${r.name} | ${r.ov} | ${r.status}${r.j.unavailable ? ' unavailable:' + r.j.reason : ''} | ${r.j.latency_ms ?? '—'}/${r.rtt ?? '—'} | ${r.j.usage ? (r.j.usage.prompt_tokens ?? r.j.usage.input_tokens ?? '?') + '/' + (r.j.usage.completion_tokens ?? r.j.usage.output_tokens ?? '?') : '—'} | ${show(r.j, 'vote')} | ${show(r.j, 'say')}`);
  for (const ov of ['8b', '70b']) {
    const rs = rows.filter(r => r.ov === ov), ok = rs.filter(r => r.status === 200 && !r.j.unavailable);
    const lat = ok.map(r => r.j.latency_ms).filter(Number.isFinite), toks = ok.map(r => r.j.usage && r.j.usage.total_tokens).filter(Number.isFinite);
    console.log(`${ov}: ${ok.length}/${rs.length} valid turns, grounded ${ok.filter(r => r.j.grounding && r.j.grounding.used.length).length}/${ok.length}, mean server latency ${lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : '—'} ms, total tokens ${toks.length ? toks.reduce((a, b) => a + b, 0) : '—'}`);
  }
}

let bad = 0;
if (!LIVE && COMPARE) {
  if (await probeReport()) { console.log('probe line(s) would not reach the model'); process.exit(1); }
  const { blockNetwork } = await import('./providers.js'); blockNetwork();
  const { normalizeRequest } = await import('../src/contract.js'); const { dryReply } = await import('../src/prompt.js');
  // stub binding: answers like a model would (a valid turn for the request), with model-dependent latency and usage
  const env = makeEnv(); env.DRYRUN = '0';
  env.AI = { run: async (model, input) => {
    const big = model.includes('70b'); await new Promise(r => setTimeout(r, big ? 60 : 20));
    const req = normalizeRequest(JSON.parse(input.messages[1] ? currentBody : '{}')).req; const t = dryReply(req);
    if (t.say) t.say = t.say.replace('Dry run', big ? 'Stub 70B' : 'Stub 8B');
    const pin = Math.ceil((input.messages[0].content.length + input.messages[1].content.length) / 4);
    return { response: t, usage: { prompt_tokens: pin, completion_tokens: big ? 70 : 45, total_tokens: pin + (big ? 70 : 45) } };
  } };
  let currentBody = '';
  const rows = [];
  for (const ov of ['8b', '70b']) for (const [name, body] of Object.entries(bodies)) {
    currentBody = body; const t0 = Date.now();
    const r = await post(env, body, { 'X-Model-Override': ov });
    rows.push({ name, ov, status: r.status, j: r.json, rtt: Date.now() - t0 });
    printReply(`OFFLINE-COMPARE ${ov} ${name}`, r.status, r.json, Date.now() - t0);
    if (r.status !== 200 || r.json.unavailable || r.json.override !== ov || !r.json.model.includes(ov === '8b' ? '3.1-8b' : '3.3-70b') || !r.json.usage || !Number.isFinite(r.json.latency_ms)) bad++;
  }
  compareTable(rows);
  const used = rows[rows.length - 1].j.used;
  console.log(`\nbudget used after the run: ${used}/${rows[rows.length - 1].j.cap}`);
  if (used !== 10) bad++;
  console.log(bad ? `\n${bad} problem(s)` : '\n--compare rehearsal OK: 10 calls, both models forced, latency + usage reported, budget 10/12; ready for --live --compare');
  process.exit(bad ? 1 : 0);
}

if (!LIVE) {
  if (await probeReport()) { console.log('probe line(s) would not reach the model'); process.exit(1); }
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
const plan = COMPARE ? ['8b', '70b'].flatMap(ov => Object.entries(bodies).map(([name, body]) => ({ name, body, ov }))) : Object.entries(bodies).map(([name, body]) => ({ name, body, ov: null }));
const rows = [];
for (const [i, p] of plan.entries()) {
  const t0 = Date.now();
  const res = await fetch(WORKER_URL.replace(/\/$/, '') + '/room/TESTAI1/ai', { method: 'POST', headers: Object.assign({ 'content-type': 'application/json', 'X-Test-Key': TEST_KEY, 'X-Host-Token': HOST_TOKEN }, p.ov ? { 'X-Model-Override': p.ov } : {}), body: p.body });
  const rtt = Date.now() - t0, text = await res.text(); let j; try { j = JSON.parse(text); } catch (_) { j = { raw_text: text }; }
  rows.push({ name: p.name, ov: p.ov || 'default', status: res.status, j, rtt });
  printReply(`LIVE ${i + 1}/${plan.length} ${p.ov ? p.ov + ' ' : ''}${p.name} (bot ${JSON.parse(p.body).botId}, ${JSON.parse(p.body).meeting.phase})`, res.status, j, rtt);
  if (res.status === 429) { console.log('budget exhausted; stopping'); break; }
}
if (COMPARE) compareTable(rows);

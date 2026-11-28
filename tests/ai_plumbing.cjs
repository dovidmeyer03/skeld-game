// Offline tests for three AI meeting plumbing fixes in index.html. Run: node tests/ai_plumbing.cjs
// Playwright + headless Chromium. All network is blocked: the /ai route is a local stub, everything else is aborted.
//  1. Timeout alignment: aiCall gives up after AI_TIMEOUT_MS, which is longer than the worker deadline it waits for.
//  2. chatEpoch: unrelated human chat during an in-flight call no longer discards the reply or re-calls the model;
//     naming the in-flight bot triggers at most AI_RETRY_CAP (1) retry, after which the reply is used.
//  3. botVote: with AI on and no usable AI vote, an eyewitness still votes the killer instead of skipping.
const { chromium } = require('playwright');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const FILE = 'file://' + require('path').resolve(__dirname, '../index.html');
let fail = 0, total = 0;
const check = (n, ok, info) => { total++; if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} | ${n}${info ? ' | ' + info : ''}`); };

async function setup(browser, aiHandler) {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 } });
  await ctx.route('**/*', r => { const u = r.request().url(); if (u.startsWith('file:')) return r.continue(); if (/\/room\/[^/]+\/ai$/.test(u)) return aiHandler(r); return r.abort(); });
  const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message));
  await pg.goto(FILE); await sleep(300);
  await pg.evaluate(() => { __K.AI.code = 'OFFLINE'; __K.AI.tok = 'offline-token'; __K.newGame({ imp: false }); __K.G.mode = 'play'; for (const a of __K.G.agents) a.imp = false; __K.G.agents[4].imp = true; });
  return { pg, errs, ctx };
}

(async () => {
  const browser = await chromium.launch();

  // ---------- 1. timeout alignment
  {
    const { pg, ctx } = await setup(browser, () => { /* never answers */ });
    const T = await pg.evaluate(() => __K.AI_TIMING());
    check('timeout: client waits longer than the worker deadline (2 s margin)', T.AI_TIMEOUT_MS === T.AI_WORKER_DEADLINE_MS + 2000 && T.AI_WORKER_DEADLINE_MS === 10000, JSON.stringify(T));
    const t0 = Date.now();
    await pg.evaluate(() => __K.callMeeting('button', __K.G.player, null));
    let entry = null;
    for (let i = 0; i < 80 && !entry; i++) { await sleep(250); entry = await pg.evaluate(() => __K.AI.log.find(l => l.status === -1) || null); }
    const took = entry ? entry.t - t0 : null;
    // meeting intro (~2.8 s) + debounce/gaps happen before the first call; the call itself must abort at AI_TIMEOUT_MS
    check('timeout: an unanswered call is abandoned at AI_TIMEOUT_MS, not earlier', entry && took >= T.AI_TIMEOUT_MS && took <= T.AI_TIMEOUT_MS + 6000, entry ? `aborted ${took} ms after the meeting started` : 'no abort seen');
    await ctx.close();
  }

  // ---------- 2. chatEpoch: no discard on unrelated chat; capped retry on a direct mention
  {
    const calls = [];
    const { pg, errs, ctx } = await setup(browser, async r => {
      const body = JSON.parse(r.request().postData()); calls.push({ bot: body.botId, t: Date.now() });
      await sleep(1500);
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ say: `${body.botId} reporting, call ${calls.length}.`, vote: null }) });
    });
    await pg.evaluate(() => { __K.callMeeting('button', __K.G.player, null); });
    // wait for the first call to be in flight, then chat something unrelated
    for (let i = 0; i < 40 && !calls.length; i++) await sleep(100);
    const first = calls[0] && calls[0].bot;
    await sleep(300);
    await pg.evaluate(() => __K.playerSay('Let us all stay calm and think.'));
    await sleep(2200);
    const r1 = await pg.evaluate(b => ({ posted: __K.G.M.lines.some(l => l.text === `${b} reporting, call 1.`), callsFor: null }), first);
    check('chatEpoch: unrelated chat during a call keeps the reply (posted)', r1.posted, `bot ${first}`);
    check('chatEpoch: unrelated chat does not re-call the same bot', calls.filter(c => c.bot === first).length === 1, `calls for ${first}: ${calls.filter(c => c.bot === first).length}`);
    // now: name the bot whose call is in flight
    const n0 = calls.length;
    for (let i = 0; i < 60 && calls.length === n0; i++) await sleep(100);
    const target = calls[calls.length - 1].bot, before = calls.filter(c => c.bot === target).length;
    await sleep(200);
    await pg.evaluate(t => __K.playerSay(`${t}, where were you exactly?`), target);
    for (let i = 0; i < 60 && calls.filter(c => c.bot === target).length === before; i++) await sleep(100);
    const retried = calls.filter(c => c.bot === target).length === before + 1;
    check('chatEpoch: naming the in-flight bot retries it once with the fresh chat', retried, `bot ${target}`);
    // mention again during the retry: cap reached, so the retry's reply is used, no third call
    await sleep(200);
    await pg.evaluate(t => __K.playerSay(`${t}, answer please.`), target);
    await sleep(3500);
    const callsT = calls.filter(c => c.bot === target).length;
    const st = await pg.evaluate(t => { const M = __K.G.M, b = __K.G.agents.find(a => a.name === t);
      return { retries: (M.aiRetry || {})[b.id + ':' + M.phase] || 0, posted: M.lines.some(l => l.who === b.id && /reporting/.test(l.text)) }; }, target);
    // the stale-retry counter is capped at 1; any further call is the game's normal "a human addressed you, answer"
    // response (one per human question: 2 questions here), never a stale-reply retry
    check('chatEpoch: retry cap holds (1 stale retry per bot per phase) and the capped reply is posted', st.retries === 1 && st.posted && callsT <= before + 2,
      `stale retries ${st.retries}, calls for ${target}: ${callsT} (${before} before the mention + 1 retry + at most 1 answer to the 2nd question), posted ${st.posted}`);
    // pre-call debounce: no call starts within AI_CHAT_QUIET_MS of a human line (unless the 3 s cap is hit)
    const T = await pg.evaluate(() => __K.AI_TIMING());
    const tSay = Date.now(); await pg.evaluate(() => __K.playerSay('one more thought from me'));
    await sleep(T.AI_CHAT_QUIET_MS + 2500);
    const early = calls.filter(c => c.t > tSay && c.t < tSay + T.AI_CHAT_QUIET_MS - 150);
    check('chatEpoch: pre-call debounce leaves a quiet gap after human chat', early.length === 0, `${calls.filter(c => c.t > tSay).length} calls after the line, ${early.length} inside the ${T.AI_CHAT_QUIET_MS} ms gap`);
    check('no page errors', errs.length === 0, errs.join('; '));
    await ctx.close();
  }

  // ---------- 3. botVote eyewitness fallback
  {
    const { pg, ctx } = await setup(browser, r => r.abort());
    const r = await pg.evaluate(() => {
      const G = __K.G, A = G.agents; G.lastMeetT = 0; G.t = 100;
      __K.callMeeting('button', G.player, null); const M = G.M; M.aiOn = true;
      const eye = A[2], other = A[3], killer = A[4];
      eye.witness = [{ killer: killer.id, victim: A[6].id, t: 50, room: 'Med Lab' }]; A[6].alive = false;
      eye.aiVote = null; other.aiVote = null;
      const out = { eyeNoAi: __K.botVote(eye, M), otherNoAi: __K.botVote(other, M) };
      eye.aiVote = 'skip'; out.eyeAiSkip = __K.botVote(eye, M);
      other.aiVote = A[5].id; out.otherAi = __K.botVote(other, M);
      eye.aiVote = A[9].id; A[9].alive = false; out.eyeDeadTarget = __K.botVote(eye, M);
      return { out, killer: killer.id, a5: A[5].id };
    });
    check('botVote: AI on, no AI vote, eyewitness votes the killer', r.out.eyeNoAi === r.killer, JSON.stringify(r.out));
    check('botVote: AI on, no AI vote, non-witness skips', r.out.otherNoAi === 'skip');
    check('botVote: a usable AI vote still wins (incl. an explicit AI skip)', r.out.eyeAiSkip === 'skip' && r.out.otherAi === r.a5);
    check('botVote: AI vote for a now-dead player is unusable, eyewitness falls through to the killer', r.out.eyeDeadTarget === r.killer);
    await ctx.close();
  }

  await browser.close();
  console.log(`\n${total - fail}/${total} checks passed`);
  process.exit(fail ? 1 : 0);
})();

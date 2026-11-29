// Offline runner: node test/run.js  (no network, no provider). Exit code 1 on any failure.
// Suites: (1) extraction + strict schema (unchanged expectations), (2) request contract, (3) prompt properties,
// (4) behavior properties on candidate replies for real game payloads. Offline fixtures cannot prove live behavior.
import { readFileSync, readdirSync } from 'node:fs';
import { handleReply } from '../src/turn.js';
import { normalizeRequest, isAccused } from '../src/contract.js';
import { buildSystem, buildBrief, dryReply, fitMessages, evidenceClass } from '../src/prompt.js';
import { BUSY } from './busy.js';
import { fitAccounts } from './accounts.js';
import { makeEnv, post } from './worker_e2e.js';
import { PROVIDER_CASES, blockNetwork } from './providers.js';
blockNetwork(); // no real network anywhere in this suite
import { FIXTURES } from './fixtures.js';
import { SAY_MAX } from '../src/contract.js';
import { LIMITS } from '../src/turn.js';
import { SCENARIOS, REQUESTS } from './behavior.js';

let fail = 0, total = 0;
const check = (suite, name, ok, info) => { total++; if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} | ${suite} | ${name}${info ? ' | ' + info : ''}`); };
const norm = r => { const n = normalizeRequest(r); if (!n.ok) throw new Error('fixture request invalid: ' + n.reason); return n.req; };

// (1) extraction + schema
for (const f of FIXTURES) {
  const h = handleReply(f.raw, norm(f.req));
  const got = h.ok ? 'accept' : h.reason;
  let ok = got === f.expect;
  if (ok && h.ok && f.via && h.via !== f.via) ok = false;
  if (ok && h.ok) { if (Object.keys(h.turn).join() !== 'say,vote,beliefs,plan,act') ok = false; if (f.dropped && f.dropped.some(k => k in h.turn)) ok = false; }
  if (ok && !h.ok && JSON.stringify(h).includes('Med Lab with Blue')) ok = false; // rejections never carry model text
  check('extract', f.name, ok, got + (h.via ? ' via ' + h.via : '') + (ok ? '' : ' (expected ' + f.expect + ')'));
}

// (2) request contract
for (const r of REQUESTS) {
  const n = normalizeRequest(r.body);
  const got = n.ok ? 'ok' : n.reason;
  let ok = got === r.expect;
  if (ok && n.ok && r.props) ok = r.props(n.req);
  check('request', r.name, ok, got);
}

// (3) prompt properties for every captured real payload
const dir = new URL('./payloads/', import.meta.url);
for (const f of readdirSync(dir).filter(x => x.endsWith('.json'))) {
  const body = readFileSync(new URL(f, dir), 'utf8'), req = norm(JSON.parse(body));
  const sys = buildSystem(req), brief = buildBrief(req);
  check('prompt', f + ': names the bot and its role', sys.includes(req.name) && brief.includes(req.name) && (req.role === 'saboteur' ? /SABOTEUR/.test(sys) && /Never reveal/.test(sys) : /You are CREW/.test(sys)));
  check('prompt', f + ': states phase rules', req.phase === 'play' ? /"act": required/.test(sys) : req.phase === 'voting' ? /"vote": required/.test(sys) : /required, never empty/.test(sys));
  check('prompt', f + ': offers no silent escape hatch for this phase', !(req.phase !== 'play' && /stay silent|or ""/.test(sys)) && !(req.phase === 'voting' && /"vote": null/.test(sys)) && !(req.phase === 'play' && /"act": null/.test(sys)));
  check('prompt', f + ': every evidence line and chat line reaches the model', req.evidence.every(e => brief.includes(e)) && (req.phase === 'play' || req.chat.every(c => brief.includes(c.text))));
  check('prompt', f + ': option meanings explained', req.options.every(o => new RegExp('- ' + o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' = ').test(brief)));
  check('prompt', f + ': accused bot is told to answer', !(req.phase !== 'play' && isAccused(req)) || /being accused/.test(brief));
  const fit = fitMessages(req, 4000);
  check('prompt', f + ': fitted model input under 4,000 chars', fit.ok && fit.size < 4000, fit.ok ? `${fit.size} chars, omitted ${JSON.stringify(fit.omitted)}` : fit.reason);
  check('prompt', f + ': real payload end to end: every line reaches the model, or is explicitly marked', fit.ok && fitAccounts(req, fit));
  const d = handleReply(JSON.stringify(dryReply(req)), req);
  check('prompt', f + ': dry-run reply passes the same validation', d.ok, d.ok ? 'ok' : d.reason);
}

// (3b) fitting: busy meetings
for (const bz of BUSY) {
  if (bz.expect === 'body_too_large') continue; // checked through the worker below
  const req = norm(bz.body), fit = fitMessages(req, 4000);
  if (bz.expect === 'cannot_fit') { check('busy', bz.name, !fit.ok && fit.reason === 'cannot_fit', fit.ok ? 'fitted' : `413 ${fit.reason} (${fit.size} chars)`); continue; }
  check('busy', bz.name + ': fits under 4,000', fit.ok && fit.size < 4000, fit.ok ? `${fit.size} chars` : fit.reason);
  check('busy', bz.name + ': nothing silently lost', fit.ok && fitAccounts(req, fit), fit.ok ? 'omitted ' + JSON.stringify(fit.omitted) : '');
  if (fit.ok && req.phase !== 'play') {
    const brief = fit.messages[1].content, me = req.chat.filter(c => new RegExp('\\b' + req.name + '\\b').test(c.text));
    check('busy', bz.name + ': messages addressed to the bot survive longer than others', !me.length || me.filter(c => brief.includes(c.text.slice(0, 60))).length / Math.max(1, me.length) >= req.chat.filter(c => brief.includes(c.text.slice(0, 60))).length / req.chat.length);
    check('busy', bz.name + ': accusation warning kept', !/WARNING/.test(buildBrief(req)) || /WARNING/.test(brief));
  }
  if (fit.ok) { const d = handleReply(JSON.stringify(dryReply(req)), req); check('busy', bz.name + ': dry-run turn validates', d.ok, d.ok ? 'ok' : d.reason); }
}

// (3c) end to end through the worker's fetch handler (offline stubs, dry run): real payloads + busy + oversize
{
  const env = makeEnv();
  const all = readdirSync(dir).filter(x => x.endsWith('.json')).map(f => ({ name: f, body: readFileSync(new URL(f, dir), 'utf8'), expect: 200 }))
    .concat(BUSY.map(b => ({ name: b.name, body: b.raw || JSON.stringify(b.body), expect: b.expect === 'fit' ? 200 : 413, reason: b.expect === 'fit' ? null : b.expect })));
  for (const c of all) {
    env.BUDGET = makeEnv().BUDGET; // fresh dry-run budget per case: this checks routing/fitting, not the cap
    const r = await post(env, c.body);
    const ok = r.status === c.expect && (c.expect !== 200 || (!r.json.unavailable && r.json.omitted !== undefined)) && (!c.reason || r.json.reason === c.reason);
    check('worker', c.name, ok, `${r.status} ${r.json.reason || (r.json.unavailable ? 'unavailable' : 'turn')} omitted=${JSON.stringify(r.json.omitted || {})}`);
  }
}

// (3d) provider routing (stubs only)
for (const c of PROVIDER_CASES) { let ok = false, info = ''; try { ok = await c.run(); } catch (e) { info = e.message; } check('provider', c.name, ok, info); }
// real-mode worker path with stubbed providers: the response says which provider/model answered; reservation still counted
{
  const env = makeEnv(); env.DRYRUN = '0';
  env.AI = { run: async m => { if (m.includes('70b')) throw new Error('down'); return { response: { say: 'I saw White kill Red in Med Lab.', vote: null, beliefs: { White: 'suspect' }, plan: 'Vote White.', act: null } }; } };
  const r = await post(env, readFileSync(new URL('v1_witness.json', dir), 'utf8'));
  check('provider', 'worker real mode: 70B down -> 8B answer validated, provenance reported', r.status === 200 && r.json.model === '@cf/meta/llama-3.1-8b-instruct-fp8-fast' && r.json.provider === 'workers-ai' && r.json.used === 1 && r.json.mode === 'real', `${r.status} ${r.json.provider} ${r.json.model}`);
  env.AI = { run: async () => { throw new Error('down'); } };
  const r2 = await post(env, readFileSync(new URL('v1_witness.json', dir), 'utf8'));
  check('provider', 'worker real mode: all providers down -> 502 provider_error, reservation kept', r2.status === 502 && r2.json.error === 'provider_error' && r2.json.used === 2 && r2.json.attempts.length === 3, `${r2.status} used=${r2.json.used}`);
  // override through the worker: invalid value -> 400 before any reservation; valid -> forced model, latency + usage reported
  const env2 = makeEnv(); env2.DRYRUN = '0';
  env2.AI = { run: async m => ({ response: { say: 'I saw White kill Red in Med Lab.', vote: null, beliefs: { White: 'suspect' }, plan: 'Vote White.', act: null }, usage: { prompt_tokens: 900, completion_tokens: 50, total_tokens: 950 } }) };
  const witness = readFileSync(new URL('v1_witness.json', dir), 'utf8');
  const bad = await post(env2, witness, { 'X-Model-Override': 'gpt-4' });
  check('provider', 'worker: unknown X-Model-Override -> 400, no budget used', bad.status === 400 && bad.json.reason === 'bad_request:model_override', `${bad.status} ${bad.json.reason}`);
  const g8 = await post(env2, witness, { 'X-Model-Override': '8b' }), g70 = await post(env2, witness, { 'X-Model-Override': '70b' });
  check('provider', 'worker: override 8b / 70b force the model and report latency_ms + usage; budget counts both', g8.status === 200 && g70.status === 200 && g8.json.model.includes('3.1-8b') && g70.json.model.includes('3.3-70b')
    && g8.json.override === '8b' && Number.isFinite(g8.json.latency_ms) && g8.json.usage.total_tokens === 950 && g8.json.used === 1 && g70.json.used === 2, `8b ${g8.json.model} used=${g8.json.used}; 70b ${g70.json.model} used=${g70.json.used}`);
  // budget cap is 12: one --compare run (10 calls) fits
  const env3 = makeEnv(); let last;
  for (let i = 0; i < 13; i++) last = await post(env3, witness);
  check('provider', 'budget cap 12: calls 1-12 admitted, 13th -> 429', last.status === 429 && last.json.cap === 12 && last.json.used === 12, `${last.status} used=${last.json.used}/${last.json.cap}`);
}

// (4) behavior properties
for (const sc of SCENARIOS) {
  const req = norm(JSON.parse(readFileSync(new URL(sc.payload, dir), 'utf8')));
  for (const c of sc.cases) {
    const h = handleReply(typeof c.raw === 'string' ? c.raw : JSON.stringify(c.raw), req);
    let ok, info;
    if (c.expect === 'accept') {
      ok = h.ok; info = h.ok ? 'accept used=' + JSON.stringify(h.grounding.used) : h.reason;
      if (ok) {
        const t = h.turn;
        // properties, not exact strings
        if (req.phase === 'discussion' && !/[A-Za-z]{2,}/.test(t.say)) ok = false;
        if (Object.keys(t.beliefs).some(k => !req.targets.includes(k))) ok = false;
        if (t.vote && t.vote !== 'skip' && t.beliefs[t.vote] !== 'suspect') ok = false;
        if (req.phase === 'voting' && t.vote === null) ok = false;
        if (req.options.length && !req.options.includes(t.act)) ok = false;
        if (req.phase === 'play' && t.say !== '') ok = false;
        if (c.props && !c.props(t, h, req)) ok = false;
      }
    } else {
      ok = !h.ok && h.reason === c.expect && (c.expect.startsWith('behavior:') ? h.unavailable === true : h.unavailable === false);
      info = h.ok ? 'accepted' : h.reason + (h.unavailable ? ' (explicit unavailable)' : '');
    }
    check('behavior', sc.name + ': ' + c.name, ok, info);
  }
}

// (9) direct-address answers: budget and ordering (small talk / compliments were ignored in the Nov 28 live test)
{
  const base = norm({ botId: 'Lime', meeting: { phase: 'discussion', round: 2 }, memories: ['You are crew. You only know what you saw yourself.', 'You saw Blue in Med Lab.'], chat: [], targets: ['Red', 'Blue', 'Cyan'] });
  const sys = buildSystem(base), d = sys.slice(sys.indexOf('MEETING, DISCUSSION'));
  const iAnswer = d.search(/OPENS with a brief, natural answer/), iEvid = d.search(/then gives your evidence/), iOther = d.search(/Otherwise share your strongest evidence/);
  check('prompt', 'discussion say budget is SAY_MAX (240), the same number the contract enforces', SAY_MAX === 240 && LIMITS.say === SAY_MAX && d.includes(`at most ${SAY_MAX} characters`) && !/\b200 characters\b/.test(sys), `SAY_MAX=${SAY_MAX} LIMITS.say=${LIMITS.say}`);
  check('prompt', 'discussion: answering a direct address comes before evidence', iAnswer >= 0 && iEvid > iAnswer && iOther > iEvid, `answer@${iAnswer} evidence@${iEvid} otherwise@${iOther}`);
  check('prompt', 'discussion: direct address covers questions, accusations, small talk, compliments, off-topic', ['a question about what you did', 'an accusation', 'small talk', 'a compliment', 'an off-topic remark'].every(k => d.includes(k)));
  const others = ['voting', 'play'].map(ph => buildSystem(norm({ botId: 'Lime', meeting: { phase: ph, round: 2 }, memories: ['You are crew. You only know what you saw yourself.'], chat: [], targets: ['Red', 'Blue', 'Cyan'], ...(ph === 'play' ? { ext: { v: 1, options: ['wander'] } } : {}) })));
  check('prompt', 'voting and play instructions unchanged (no direct-address rule)', others.every(s => !s.includes('OPENS with')), '');
  // fitting under pressure still keeps old chat lines that name the bot (the compliment and the question)
  const filler = [...Array(26)].map((_, k) => ({ speaker: ['Red', 'Blue', 'Cyan'][k % 3], text: `Line ${k}: I was doing tasks in Records and Navigation, then walked past Storage and the Reactor without seeing anything odd at all.` }));
  const chat = [{ speaker: 'Red', text: 'Lime, nice outfit by the way.' }, { speaker: 'Blue', text: 'Lime, why were you following me?' }].concat(filler);
  const req = norm({ botId: 'Lime', meeting: { phase: 'discussion', round: 2 }, memories: ['You are crew. You only know what you saw yourself.', 'You saw Blue in Med Lab.'], chat, targets: ['Red', 'Blue', 'Cyan'] });
  const fit = fitMessages(req, 4000), u = fit.ok ? fit.messages[1].content : '';
  check('prompt', 'fitMessages spares chat lines that name the bot (compliment + question survive a full chat)', fit.ok && u.includes('Lime, nice outfit by the way.') && u.includes('Lime, why were you following me?') && (fit.omitted.chat || 0) > 0, fit.ok ? `chat dropped ${fit.omitted.chat}, size ${fit.size}` : fit.reason);
}

// (10) the request contract's 30-line cut spares older lines that speak to the bot (compliment/question at the start of a long meeting)
{
  const filler = [...Array(40)].map((_, k) => ({ speaker: ['Red', 'Blue', 'Cyan'][k % 3], text: `Line ${k}: tasks in Records, nothing odd.` }));
  const chat = [{ speaker: 'Red', text: 'Lime, nice outfit by the way.' }, { speaker: 'Blue', text: 'Lime, why were you following me?' }, { speaker: 'Lime', text: 'Lime here, I was in Med Lab.' }].concat(filler);
  const n = normalizeRequest({ botId: 'Lime', meeting: { phase: 'discussion', round: 2 }, memories: ['You are crew. You only know what you saw yourself.'], chat, targets: ['Red', 'Blue', 'Cyan'] });
  const c = n.ok ? n.req.chat : [], txt = c.map(x => x.text);
  check('request', '30-line chat cut keeps older lines naming the bot, in order, and counts the rest', n.ok && c.length === 30 && txt[0] === 'Lime, nice outfit by the way.' && txt[1] === 'Lime, why were you following me?' && !txt.includes('Lime here, I was in Med Lab.') && txt[29] === 'Line 39: tasks in Records, nothing odd.' && n.req.dropped.chat === chat.length - 30, n.ok ? `kept ${c.length}, dropped ${n.req.dropped.chat}` : n.reason);
  const few = normalizeRequest({ botId: 'Lime', meeting: { phase: 'discussion', round: 2 }, memories: ['You are crew. You only know what you saw yourself.'], chat: filler.slice(0, 12), targets: ['Red', 'Blue', 'Cyan'] });
  check('request', 'chat under 30 lines passes through unchanged', few.ok && few.req.chat.length === 12 && few.req.dropped.chat === 0);
}

console.log(`\n${total - fail}/${total} checks passed`);
process.exit(fail ? 1 : 0);

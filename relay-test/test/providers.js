// Provider-routing tests, fully offline: globalThis.fetch and env.AI are stubs that record calls. Any real network
// attempt throws. Run as part of test/run.js.
import { callModel, GROQ_URL, GROQ_MODEL, CF_MODELS, MAX_TOKENS, REQUEST_DEADLINE_MS, CLIENT_TIMEOUT_MS, MIN_ATTEMPT_MS, MODEL_OVERRIDES } from '../src/providers.js';
import { execFileSync } from 'node:child_process';

const TURN = JSON.stringify({ say: 'I saw White kill Red in Med Lab.', vote: null, beliefs: { White: 'suspect' }, plan: 'Vote White.', act: null });
const MSGS = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'brief' }];

export function blockNetwork() {
  globalThis.fetch = async (url) => { throw new Error('NETWORK BLOCKED in offline tests: ' + url); };
}
function fakeFetch(handler) { const calls = []; globalThis.fetch = async (url, init) => { calls.push({ url, init }); return handler(url, init); }; return calls; }
function fakeAI(handler) { const calls = []; return { calls, run: async (model, input) => { calls.push({ model, input }); return handler(model, input); } }; }
const resp = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const groqOK = () => resp(200, { choices: [{ message: { content: TURN } }] });

export const PROVIDER_CASES = [
  { name: 'no GROQ_API_KEY: Workers AI 70B is used; Groq never contacted', run: async () => {
    const f = fakeFetch(() => { throw new Error('should not be called'); }); const AI = fakeAI(() => ({ response: JSON.parse(TURN) }));
    const r = await callModel({ AI }, MSGS); blockNetwork();
    return f.length === 0 && r.provider === 'workers-ai' && r.model === CF_MODELS[0] && AI.calls.length === 1 && AI.calls[0].input.max_tokens === MAX_TOKENS && r.attempts[0].outcome === 'skipped_no_key';
  } },
  { name: 'empty GROQ_API_KEY counts as unset', run: async () => {
    const f = fakeFetch(() => groqOK()); const AI = fakeAI(() => ({ response: TURN }));
    const r = await callModel({ AI, GROQ_API_KEY: '' }, MSGS); blockNetwork(); return f.length === 0 && r.provider === 'workers-ai';
  } },
  { name: 'Workers AI 70B errors: falls back to 8B', run: async () => {
    blockNetwork(); const AI = fakeAI(m => { if (m === CF_MODELS[0]) throw new Error('model unavailable'); return { response: TURN }; });
    const r = await callModel({ AI }, MSGS);
    return r.model === CF_MODELS[1] && AI.calls.map(c => c.model).join() === CF_MODELS.join() && r.attempts.map(a => a.outcome).join() === 'skipped_no_key,error,ok';
  } },
  { name: 'Workers AI 70B returns empty: falls back to 8B', run: async () => {
    blockNetwork(); const AI = fakeAI(m => m === CF_MODELS[0] ? { response: '' } : { response: TURN });
    const r = await callModel({ AI }, MSGS); return r.model === CF_MODELS[1];
  } },
  { name: 'GROQ_API_KEY set and Groq answers: Groq is primary, request shape correct, Workers AI not called', run: async () => {
    const f = fakeFetch(() => groqOK()); const AI = fakeAI(() => { throw new Error('should not be called'); });
    const r = await callModel({ AI, GROQ_API_KEY: 'test-groq-key' }, MSGS); blockNetwork();
    const b = JSON.parse(f[0].init.body);
    return r.provider === 'groq' && r.model === GROQ_MODEL && r.raw === TURN && f.length === 1 && f[0].url === GROQ_URL && f[0].init.headers.authorization === 'Bearer test-groq-key'
      && b.model === GROQ_MODEL && b.max_tokens === MAX_TOKENS && b.messages.length === 2 && AI.calls.length === 0 && !JSON.stringify(r).includes('test-groq-key');
  } },
  { name: 'Groq 429: falls back to Workers AI 70B', run: async () => {
    fakeFetch(() => resp(429, { error: { message: 'rate limit' } })); const AI = fakeAI(() => ({ response: TURN }));
    const r = await callModel({ AI, GROQ_API_KEY: 'k' }, MSGS); blockNetwork(); return r.provider === 'workers-ai' && r.model === CF_MODELS[0] && r.attempts[0].outcome === 'http_429';
  } },
  { name: 'Groq 500: falls back', run: async () => {
    fakeFetch(() => resp(500, 'oops')); const AI = fakeAI(() => ({ response: TURN }));
    const r = await callModel({ AI, GROQ_API_KEY: 'k' }, MSGS); blockNetwork(); return r.provider === 'workers-ai' && r.attempts[0].outcome === 'http_500';
  } },
  { name: 'Groq network error: falls back', run: async () => {
    fakeFetch(() => { throw new TypeError('fetch failed'); }); const AI = fakeAI(() => ({ response: TURN }));
    const r = await callModel({ AI, GROQ_API_KEY: 'k' }, MSGS); blockNetwork(); return r.provider === 'workers-ai' && r.attempts[0].outcome === 'error';
  } },
  { name: 'Groq 200 with no content: falls back', run: async () => {
    fakeFetch(() => resp(200, { choices: [] })); const AI = fakeAI(() => ({ response: TURN }));
    const r = await callModel({ AI, GROQ_API_KEY: 'k' }, MSGS); blockNetwork(); return r.provider === 'workers-ai' && r.attempts[0].outcome === 'empty';
  } },
  { name: 'everything fails: throws provider_error with all attempts listed, no key in it', run: async () => {
    fakeFetch(() => resp(429, '{}')); const AI = fakeAI(() => { throw new Error('down'); });
    try { await callModel({ AI, GROQ_API_KEY: 'secret-k' }, MSGS); blockNetwork(); return false; }
    catch (e) { blockNetwork(); return e.message === 'provider_error' && e.attempts.map(a => a.outcome).join() === 'http_429,error,error' && !JSON.stringify(e.attempts).includes('secret-k'); }
  } },
  // ---- deadline: the worker always answers inside REQUEST_DEADLINE_MS
  { name: 'deadline: with < MIN_ATTEMPT_MS left no provider is started; error is timeout', run: async () => {
    blockNetwork(); const AI = fakeAI(() => ({ response: TURN }));
    try { await callModel({ AI }, MSGS, { started: Date.now() - (REQUEST_DEADLINE_MS - MIN_ATTEMPT_MS + 500) }); return false; }
    catch (e) { return e.message === 'timeout' && AI.calls.length === 0 && e.attempts.filter(a => a.outcome === 'skipped_deadline').length === 2; }
  } },
  { name: 'deadline: a hung 70B call is cut at the remaining budget and the 8B fallback is not started late', run: async () => {
    blockNetwork(); const AI = fakeAI(m => new Promise(() => {})); // never answers
    const t0 = Date.now(), started = t0 - (REQUEST_DEADLINE_MS - 2500);
    try { await callModel({ AI }, MSGS, { started }); return false; }
    catch (e) { const took = Date.now() - started;
      return e.message === 'timeout' && AI.calls.length === 1 && took <= REQUEST_DEADLINE_MS + 200 && e.attempts.map(a => a.outcome).join() === 'skipped_no_key,timeout,skipped_deadline'; }
  } },
  { name: 'deadline: client timeout = worker deadline + 2 s, and matches index.html on packbody-omit-marker', run: async () => {
    if (CLIENT_TIMEOUT_MS !== REQUEST_DEADLINE_MS + 2000) return false;
    let html; try { html = execFileSync('git', ['show', 'packbody-omit-marker:index.html'], { maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch (_) { console.log('  (packbody-omit-marker not available locally; skipped the cross-branch part)'); return true; }
    const d = +(html.match(/AI_WORKER_DEADLINE_MS=(\d+)/) || [])[1], t = (html.match(/AI_TIMEOUT_MS=AI_WORKER_DEADLINE_MS\+(\d+)/) || [])[1];
    return d === REQUEST_DEADLINE_MS && d + +t === CLIENT_TIMEOUT_MS;
  } },
  // ---- benchmark override
  { name: "override '8b': exactly the 8B model, Groq skipped even with a key, usage passed through (numbers only)", run: async () => {
    const f = fakeFetch(() => groqOK()); const AI = fakeAI(() => ({ response: TURN, usage: { prompt_tokens: 812, completion_tokens: 64, total_tokens: 876, junk: 'x' } }));
    const r = await callModel({ AI, GROQ_API_KEY: 'k' }, MSGS, { override: '8b' }); blockNetwork();
    return f.length === 0 && AI.calls.length === 1 && AI.calls[0].model === MODEL_OVERRIDES['8b'] && r.model === MODEL_OVERRIDES['8b']
      && JSON.stringify(r.usage) === JSON.stringify({ prompt_tokens: 812, completion_tokens: 64, total_tokens: 876 }) && r.attempts[0].outcome === 'skipped_override' && typeof r.attempts[1].ms === 'number';
  } },
  { name: "override '70b': no fallback to 8B when it fails (apples to apples)", run: async () => {
    blockNetwork(); const AI = fakeAI(() => { throw new Error('down'); });
    try { await callModel({ AI }, MSGS, { override: '70b' }); return false; }
    catch (e) { return AI.calls.length === 1 && AI.calls[0].model === MODEL_OVERRIDES['70b'] && e.attempts.filter(a => a.provider === 'workers-ai').length === 1; }
  } },
];

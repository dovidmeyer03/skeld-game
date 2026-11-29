// Provider routing for skeld-game-relay-test. No network in tests: fetch and env.AI are stubbed there.
// Model routing, $0 / free tier only. No other models or providers can be called.
//  1. Groq free tier, llama-3.3-70b-versatile: ONLY when the GROQ_API_KEY secret is set.
//  2. Workers AI @cf/meta/llama-3.3-70b-instruct-fp8-fast (default).
//  3. Workers AI @cf/meta/llama-3.1-8b-instruct-fp8-fast: only if step 2 errors, times out or returns nothing.
// A step is skipped/abandoned on: no key, HTTP 429 or any non-2xx, network error, timeout, or an empty reply.
// One budget reservation covers one request, whichever steps it takes (at most 3 attempts).
//
// Timing: every attempt must finish inside REQUEST_DEADLINE_MS, counted from when the request arrived, so the
// worker always answers before the game client gives up (CLIENT_TIMEOUT_MS = deadline + 2 s margin; mirrors
// AI_WORKER_DEADLINE_MS / AI_TIMEOUT_MS in index.html; test/run.js checks they stay in sync). An attempt is not
// started with less than MIN_ATTEMPT_MS left.
//
// Benchmark override (test worker only, reachable only with a valid X-Test-Key): modelOverride '8b' or '70b'
// forces exactly that one Workers AI model, no Groq and no fallback, so both models answer the same requests.
export const MAX_TOKENS = 400;
export const REQUEST_DEADLINE_MS = 10000;
export const CLIENT_TIMEOUT_MS = REQUEST_DEADLINE_MS + 2000;
export const MIN_ATTEMPT_MS = 1500;
export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const GROQ_MODEL = 'llama-3.3-70b-versatile';
export const CF_MODELS = ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/meta/llama-3.1-8b-instruct-fp8-fast'];
export const MODEL_OVERRIDES = { '70b': '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '8b': '@cf/meta/llama-3.1-8b-instruct-fp8-fast' };

const byteLen = s => new TextEncoder().encode(String(s)).length;
function withTimeout(p, ms) { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); })]).finally(() => clearTimeout(t)); }

// numbers only, from whatever usage object the provider returned (Workers AI and Groq both use *_tokens names)
function usageOf(u) {
  if (!u || typeof u !== 'object') return null;
  const o = {};
  for (const k of ['prompt_tokens', 'completion_tokens', 'total_tokens', 'input_tokens', 'output_tokens']) if (Number.isFinite(u[k])) o[k] = u[k];
  return Object.keys(o).length ? o : null;
}

// Returns { raw, provider, model, attempts, usage }. attempts: {provider, model, outcome, ms, usage?, outBytes?} per try
// (no secrets, no text): usage = token counts the provider returned for that attempt; outBytes = size of a successful
// reply when no usage came back (billing estimates need both). Throws (with .attempts) only when every step failed; message 'timeout' if the last failure was one.
// opts: { started: ms timestamp the request arrived (default now), override: '8b' | '70b' | undefined }
export async function callModel(env, messages, opts) {
  const started = (opts && opts.started) || Date.now();
  const override = opts && opts.override ? MODEL_OVERRIDES[opts.override] : null;
  const attempts = [];
  const left = () => REQUEST_DEADLINE_MS - (Date.now() - started);
  const tooLate = (provider, model) => { if (left() >= MIN_ATTEMPT_MS) return false; attempts.push({ provider, model, outcome: 'skipped_deadline', ms: 0 }); return true; };

  if (override) attempts.push({ provider: 'groq', model: GROQ_MODEL, outcome: 'skipped_override', ms: 0 });
  else if (typeof env.GROQ_API_KEY === 'string' && env.GROQ_API_KEY) {
    if (!tooLate('groq', GROQ_MODEL)) {
      const t0 = Date.now();
      try {
        const r = await withTimeout(fetch(GROQ_URL, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + env.GROQ_API_KEY, 'content-type': 'application/json' },
          body: JSON.stringify({ model: GROQ_MODEL, messages, max_tokens: MAX_TOKENS, temperature: 0.7 })
        }), left());
        if (!r.ok) attempts.push({ provider: 'groq', model: GROQ_MODEL, outcome: 'http_' + r.status, ms: Date.now() - t0 });
        else {
          const j = await r.json().catch(() => null);
          const c = j && j.choices && j.choices[0] && j.choices[0].message ? j.choices[0].message.content : null;
          if (typeof c === 'string' && c.trim()) {
            attempts.push({ provider: 'groq', model: GROQ_MODEL, outcome: 'ok', ms: Date.now() - t0, usage: usageOf(j.usage), outBytes: byteLen(c) });
            return { raw: c, provider: 'groq', model: GROQ_MODEL, attempts, usage: usageOf(j.usage) };
          }
          attempts.push({ provider: 'groq', model: GROQ_MODEL, outcome: 'empty', ms: Date.now() - t0 });
        }
      } catch (e) { attempts.push({ provider: 'groq', model: GROQ_MODEL, outcome: e && e.message === 'timeout' ? 'timeout' : 'error', ms: Date.now() - t0 }); }
    }
  } else attempts.push({ provider: 'groq', model: GROQ_MODEL, outcome: 'skipped_no_key', ms: 0 });

  for (const model of override ? [override] : CF_MODELS) {
    if (tooLate('workers-ai', model)) continue;
    const t0 = Date.now();
    try {
      const out = await withTimeout(env.AI.run(model, { messages, max_tokens: MAX_TOKENS }), left());
      // normally { response: string | object, usage? }; anything else is handed on as-is and classified by handleReply
      const raw = out && typeof out === 'object' && 'response' in out ? out.response : out;
      if (raw == null || raw === '') { attempts.push({ provider: 'workers-ai', model, outcome: 'empty', ms: Date.now() - t0, usage: usageOf(out && out.usage) }); continue; }
      attempts.push({ provider: 'workers-ai', model, outcome: 'ok', ms: Date.now() - t0, usage: usageOf(out && out.usage), outBytes: byteLen(typeof raw === 'string' ? raw : JSON.stringify(raw)) });
      return { raw, provider: 'workers-ai', model, attempts, usage: usageOf(out && out.usage) };
    } catch (e) { attempts.push({ provider: 'workers-ai', model, outcome: e && e.message === 'timeout' ? 'timeout' : 'error', ms: Date.now() - t0 }); }
  }
  const last = attempts[attempts.length - 1];
  const err = new Error(last && (last.outcome === 'timeout' || last.outcome === 'skipped_deadline') ? 'timeout' : 'provider_error');
  err.attempts = attempts; throw err;
}

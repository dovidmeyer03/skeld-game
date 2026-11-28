// Provider routing for skeld-game-relay-test. No network in tests: fetch and env.AI are stubbed there.
export const MAX_TOKENS = 400;        // output cap on every model call
export const TIMEOUT_MS = 15000;      // per provider attempt (70B models are slower than 8B); the reservation is kept on timeout
// Model routing, $0 / free tier only. No other models or providers can be called.
//  1. Groq free tier, llama-3.3-70b-versatile: ONLY when the GROQ_API_KEY secret is set.
//  2. Workers AI @cf/meta/llama-3.3-70b-instruct-fp8-fast (default).
//  3. Workers AI @cf/meta/llama-3.1-8b-instruct-fp8-fast: only if step 2 errors or times out.
// A step is skipped/abandoned on: no key, HTTP 429 or any non-2xx, network error, timeout, or an empty reply.
// One budget reservation covers one request, whichever steps it takes (at most 3 attempts).
export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const GROQ_MODEL = 'llama-3.3-70b-versatile';
export const CF_MODELS = ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/meta/llama-3.1-8b-instruct-fp8-fast'];

function withTimeout(p, ms) { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); })]).finally(() => clearTimeout(t)); }

// Returns { raw, provider, model, attempts }. attempts lists every try as {provider, model, outcome} (no secrets, no text).
// Throws (with .attempts) only when every step failed; message 'timeout' if the last failure was a timeout.
export async function callModel(env, messages) {
  const attempts = [];
  if (typeof env.GROQ_API_KEY === 'string' && env.GROQ_API_KEY) {
    try {
      const r = await withTimeout(fetch(GROQ_URL, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + env.GROQ_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ model: GROQ_MODEL, messages, max_tokens: MAX_TOKENS, temperature: 0.7 })
      }), TIMEOUT_MS);
      if (!r.ok) attempts.push({ provider: 'groq', model: GROQ_MODEL, outcome: 'http_' + r.status });
      else {
        const j = await r.json().catch(() => null);
        const c = j && j.choices && j.choices[0] && j.choices[0].message ? j.choices[0].message.content : null;
        if (typeof c === 'string' && c.trim()) { attempts.push({ provider: 'groq', model: GROQ_MODEL, outcome: 'ok' }); return { raw: c, provider: 'groq', model: GROQ_MODEL, attempts }; }
        attempts.push({ provider: 'groq', model: GROQ_MODEL, outcome: 'empty' });
      }
    } catch (e) { attempts.push({ provider: 'groq', model: GROQ_MODEL, outcome: e && e.message === 'timeout' ? 'timeout' : 'error' }); }
  } else attempts.push({ provider: 'groq', model: GROQ_MODEL, outcome: 'skipped_no_key' });
  for (const model of CF_MODELS) {
    try {
      const out = await withTimeout(env.AI.run(model, { messages, max_tokens: MAX_TOKENS }), TIMEOUT_MS);
      // normally { response: string | object }; anything else is handed on as-is and classified by handleReply
      const raw = out && typeof out === 'object' && 'response' in out ? out.response : out;
      if (raw == null || raw === '') { attempts.push({ provider: 'workers-ai', model, outcome: 'empty' }); continue; }
      attempts.push({ provider: 'workers-ai', model, outcome: 'ok' });
      return { raw, provider: 'workers-ai', model, attempts };
    } catch (e) { attempts.push({ provider: 'workers-ai', model, outcome: e && e.message === 'timeout' ? 'timeout' : 'error' }); }
  }
  const err = new Error(attempts[attempts.length - 1].outcome === 'timeout' ? 'timeout' : 'provider_error');
  err.attempts = attempts; throw err;
}


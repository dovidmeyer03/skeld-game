# Production relay port (offline only, not deployed)

## Baseline

`worker.js` at commit `5b44cfe` is the production `skeld-game-relay` source, verbatim:
- 19,239 chars;
- sha256 `f169a741d9443ce34481216bbb8152093faefbd25c6b17fdb00fafd56077daed`;
- no trailing newline.

## The port (`worker.js` now)

**Only the `/ai` pipeline changed.** It is replaced by the tested pipeline from `relay-test-worker` (`../relay-test/src`):
- `normalizeRequest`;
- `fitMessages` (model input cap 4,000 chars);
- `callModel`: Groq only if `GROQ_API_KEY` is set, then Workers AI `llama-3.3-70b-instruct-fp8-fast`, falling back to `llama-3.1-8b-instruct-fp8-fast`; `max_tokens` 400; 10 s deadline from request arrival;
- `handleReply`.

**Byte-identical to the baseline:**
- routes, CORS, health, the outer body-size check;
- `BudgetCounter`;
- the `GameRoom` constructor, WebSocket and room code;
- `reserveBudget`/`refundBudget`;
- `handleAi`'s auth, rate-limit, day-rollover and body-cap section.

`test/e2e.js` checks each of these against `5b44cfe`. Removed:
- `validateAiBody`, `buildPrompt`, `parseAiOutput`;
- the old system prompt, single-model constants and flat 8B rates.

**Bindings:** the same three (`GAME_ROOMS`, `BUDGET`, `AI`), and no new ones. No Groq key, so Groq is skipped.

**Deploying:** the source imports `../relay-test/src/*`, so deploy it bundled.
- With wrangler, bundling is automatic.
- For a dashboard paste, bundle first: `esbuild relay-prod/worker.js --bundle --format=esm --platform=neutral --outfile=worker.bundled.js`.
- The bundle checked offline was 37,087 bytes with no remaining imports, and `e2e.js` passed 28/28 against it.

## Compatibility with the live client (`main`'s `index.html`)

**Error codes (`error` value) are exact:**

| Status | `error` | When |
|---|---|---|
| 401 | `unauthorized` | |
| 429 | `rate_limited` | |
| 429 | `ai_quota` | |
| 400 | `invalid_request` | |
| 502 | `ai_unavailable` | Provider error or timeout |
| 502 | `ai_invalid` | Reply rejected by `handleReply` |

- A 400 or 502 may also carry a `reason` code, which the client ignores. The model's text is never returned.

**A 200 carries:**
- `say` (string), `vote` (a target name, `"skip"` or null), `beliefs`, `plan`, `act`;
- `ai: { roomBudgetUsed, reserved, spent, refunded }`;
- informational fields: `grounding`, `omitted`, `via`, `provider`, `model`, `usage`, `attempts`, `latency_ms`.

A reply the behavior rules reject returns `200 { unavailable: true, reason, ai, ... }` without `say`; the client falls back. **`AI_MAX_BODY` stays 4096.**

## Budget

| Setting | Value |
|---|---|
| Reserve | **150** neurons per request (was 40) |
| Room cap | 3,000 per day (was 1,500) |
| Global cap | 8,000 per day (`BudgetCounter`, unchanged) |
| 70B rates (neurons per token) | in 26668e-6, out 204805e-6 |
| 8B rates (neurons per token) | in 4119e-6, out 34868e-6 |
| Groq | 0 (not Workers AI) |

**Spent** is the sum over the request's attempts:
- **Usage reported:** an attempt that returned usage counts that usage at its own model's rates. That also covers an empty reply that reported usage.
- **No usage, success:** input bytes plus output bytes at that model's rates. This is prod's convention of counting bytes as tokens, which overestimates and so gives a conservative refund.
- **No usage, error, timeout or empty reply:** input cost only.
- **Skipped attempts:** 0.

`spent = min(150, ceil(sum))` and `refund = 150 - spent`, never negative and never more than reserved. It is refunded to both the global counter and the room's daily counter.

**Provider error:**
- The baseline refunded nothing (it leaked the whole reserve).
- The port refunds everything except the input cost of the attempts that ran, per the updated spec.
- This replaces the earlier draft's "refund the full reserve on provider error": attempts that reached the provider may have been billed for input.

**Kept as in the baseline (not changed, flagged):** when the room check passes but the global reserve fails, the room counter keeps the 150 it added. This was already so in production.

## Not done here (owner decisions)

- The `meeting.accused` scripted-claims bug in the game client.
- Any deploy, live call, Cloudflare API use, or change to `main`, `packbody-omit-marker` or `index.html`.

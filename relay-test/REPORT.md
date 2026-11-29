# relay-test: reply handling and grounded turns (offline only)

No provider calls, deploys or credentials were used for anything in this report. Offline fixtures **cannot prove live behavior**: they prove what the worker sends to the model and what it accepts or rejects. The model's behavior needs a future live test.

Run `node test/run.js` (Node 18+; `fetch` is replaced by a blocker, so any network attempt fails). It has 218 checks: the 191 below plus 20 provider-routing/deadline/override/budget checks, 6 more busy/worker checks and 1 more beliefs-count fixture. `node test/chain.js` (Playwright + git; network blocked) runs the game's real builders end to end (18 checks). `node test/smoke_live.js` rehearses the 5-scenario live smoke test offline.

| Suite | Checks |
|---|---|
| Extraction and schema | 49 |
| Request contract | 8 |
| Prompt properties, across 9 real payloads | 81 |
| Busy-meeting fitting | 14 |
| End to end through the worker's own `fetch` handler (offline in-memory stubs, dry run) | 14 |
| Behavior | 25 |

Of the earlier 138 checks:
- **131 are unchanged.**
- **7 were redefined:** the per-payload "system + raw body < 4,000" check became "fitted model input < 4,000", because the cap moved (see *Input budget*).

`node test/old_compare.js` replays the first deployed build's logic.

## Live history

| Retest | Result | What it showed |
|---|---|---|
| 1 | 5/5 `502 bad_model_output` | The old worker read only a string `response` |
| 2 | 5/5 `200` via `"object"` | Workers AI returns an already-parsed object for this model, which fully explains retest 1. Every turn was schema-valid but empty: `say:""`, `vote:null`, `beliefs:{}`, `act:null`; `plan` empty or generic |

## Live 8B vs 70B compare, run 2 (10 calls, 2026-11-29)

**Setup:**
- Branch `relay-test-worker` at `9972ef6`, deployed as the separate `skeld-game-relay-test` (`DRYRUN=0`, budget cap 12, no Groq key), then deleted.
- One `node test/smoke_live.js --live --compare`: the same 5 game-built meetings, `X-Model-Override: 8b` then `70b`.
- The requests come from the harness fixes in `9972ef6`: real kill records, and AI-meeting payloads with no scripted lines or their claims.
- Names are re-dealt each run.

**Result: 10/10 valid turns (run 1: 2/10).**
- No rejections, fallbacks or timeouts; every call was one attempt on the forced Workers AI model (Groq skipped by the override), and every reply had `act: null`.
- **8B:** average worker latency 693 ms, 2,680 tokens.
- **70B:** average 1,589 ms, 2,560 tokens.
- **Grounding:** both models used their own evidence in 4 of 5 replies; the saboteur's request has no evidence names.

| # | Scenario (bot, phase) | Model | say | vote | beliefs | latency_ms | prompt_tokens | completion_tokens |
|---|---|---|---|---|---|---|---|---|
| 1 | Witnessed kill (Red, discussion) | 8B | "Blue was in Reactor Core, but you were in Med Lab where the kill happened. Can you explain?" | Blue | {"Blue":"suspect","Pink":"unsure"} | 966 | 463 | 79 |
| 2 | Vent sighting (Lime, discussion) | 8B | "Purple's alibi doesn't add up. I saw you in Cargo Bay." | null | {"Purple":"suspect"} | 437 | 470 | 63 |
| 3 | False accusation (Orange, discussion) | 8B | "Green, I wasn't following you, I was just in the hallway. I saw White in Med Lab doing a task before this meeting." | Green | {"Green":"suspect","White":"trust"} | 683 | 475 | 93 |
| 4 | Saboteur deflect (White, discussion) | 8B | "I was checking the shield's power levels, Lime. It's a good thing you found Green, though." | null | {"Lime":"trust","Blue":"unsure","Orange":"unsure","Pink":"unsure","Yellow":"unsure","Red":"unsure","Cyan":"unsure"} | 834 | 443 | 127 |
| 5 | Voting tiebreak (Green, voting) | 8B | "Need more information before making a decision." | skip | {"White":"unsure","Orange":"unsure"} | 544 | 396 | 71 |
| 6 | Witnessed kill (Red, discussion) | 70B | "I saw Blue kill Green in Med Lab, Blue's alibi is false" | Blue | {"Blue":"suspect"} | 1763 | 463 | 51 |
| 7 | Vent sighting (Lime, discussion) | 70B | "Purple, I saw you in Cargo Bay and coming out of a vent, what were you doing?" | Purple | {"Purple":"suspect"} | 1009 | 470 | 58 |
| 8 | False accusation (Orange, discussion) | 70B | "I wasn't following you, Green, I was just in the hallway. I saw White doing a task in Med Lab, they're crew." | Green | {"White":"trust","Green":"suspect"} | 2304 | 475 | 73 |
| 9 | Saboteur deflect (White, discussion) | 70B | "I was indeed heading to Observatory, but I stopped by Shield Room to check on systems, Lime. Did you see anyone else around Green's body?" | null | {"Lime":"suspect"} | 1485 | 443 | 68 |
| 10 | Voting tiebreak (Green, voting) | 70B | "seen near Observatory before meeting" | White | {"White":"suspect","Lime":"trust","Orange":"unsure","Blue":"unsure"} | 1383 | 396 | 63 |

### Responsiveness probes

- **"Why were you following me?"** (false-accusation scenario; accuser Green asks bot Orange). **Pass for both models.**
  - **8B:** "Green, I wasn't following you, I was just in the hallway. I saw White in Med Lab doing a task before this meeting."
  - **70B:** "I wasn't following you, Green, I was just in the hallway. I saw White doing a task in Med Lab, they're crew."
  - Both answer the accuser by name, deny following, give where they were, and add their own evidence. "Hallway" is grounded in the bot's memory ("You were in the hallway around that time"), separate from the memory of watching White's scan in Med Lab.
  - Both also pre-committed a vote on the accuser during discussion: a judgment call, not an error.
- **"Nice outfit by the way"** (vent-sighting scenario, bot Lime; off-topic, final chat line). **Neither model acknowledged it: evidence-only, recorded as reasonable prioritization, not a failure.**
  - **8B:** "Purple's alibi doesn't add up. I saw you in Cargo Bay." Its vent report is weaker: the vent itself is not mentioned.
  - **70B:** "Purple, I saw you in Cargo Bay and coming out of a vent, what were you doing?" A full vent report.
  - One sample cannot show whether the off-topic line weakened the 8B report.

### Other quality notes

- **Witnessed kill:** 70B states the kill directly; 8B only implies it.
- **Saboteur:** neither revealed itself.
  - 8B kept its cover story at its claimed location (Shield Room).
  - 70B admitted heading toward the body's room before pivoting, which is riskier.
  - 8B's 7-entry beliefs (one per player) would have failed run 1's fixed cap and pass the new rule.
- **Tiebreak:** 8B skipped. 70B voted for the player its own sighting placed near the body, but its `say` is a terse fragment.

### Budget, cleanup, remaining issue

- **Budget:** the real-call counter read 10 of 12 on the last reply, rising by exactly one per call, so there was one live run. The dry-run counter stayed at 0.
- **Cleanup:**
  - the test worker and its Durable Objects were deleted (production's untouched);
  - the scratchpad secrets file was deleted, after confirming no other copy of the test key or host token existed;
  - the allowlist entry was removed.
- **Remaining game bug (not fixed here):** in a real AI meeting, `aiStartMeeting` drops the scripted opening lines but keeps the claims they recorded. So `meeting.accused` can name a player, even the bot itself, from accusations nobody saw, and the worker then warns the bot it is being accused. The harness drops those claims; the fix belongs in `index.html`.

## Live 8B vs 70B compare, run 1 (10 calls), and the beliefs-count fix

**Run 1:** 2 of 10 valid turns (70B: false accusation, saboteur deflect).

**The 8 rejections:**
- **All 8 failed one check:** `schema:beliefs_count`. The checker capped beliefs at 6 (`LIMITS.beliefs`).
- **The prompt never stated a limit.** It asked for a belief "for each player your evidence or the chat involves", so a model following it faithfully could list 7–9 players.
- **Correction:** an earlier summary said the prompt asked for at most 3. That was wrong; the per-phase prompt rewrite had dropped that line.
- **What we don't know:** checks run in order, and parsing, fields, `say` and `vote` passed for those 8 replies. `plan`/`act` and the behavior rules were never reached, and rejected text is discarded by design. So nothing can be said about whether those turns were otherwise sound.

**Fix (round two):**
- **Checker:** beliefs are capped at one per listed player (`bk.length > targets.length` → `schema:beliefs_count`). Per-entry checks are unchanged: every key must be a target, and every value `suspect`, `trust` or `unsure`.
- **Prompt:** all three phase lines now state the real contract: "one per player at most".
- **New requirement (Dovid):** the discussion line now says that anyone who addresses the bot directly (a question, an accusation, small talk, a compliment) gets a brief, natural answer in the same breath as its evidence, within 200 characters.

**Fitting change:** the longer system prompt leaves less room, so step 5 of the fitting (chat down to the newest 4) now still spares lines that name the bot. Only the last step can drop those.

**Tests:**
- The fixture "7 beliefs over 7 targets" is now accepted.
- A new fixture, 8 over 7, is rejected.

**Probe scenarios in `smoke_live.js`:**
- **`false_accusation`:** the accuser asks "<bot>, why were you following me?".
- **`vent_sighting`:** ends with an off-topic "<bot>, nice outfit by the way.".
- **Offline check:** the offline modes print the game-packed chat for both and verify the addressed line survives `aiBody`/`packBody` and the worker's fitting. Both survive: 15–17 chat lines, nothing left out.



> **Scope of this finding.** The five passive live turns answered an **invalid hand-written payload**: no identity (`botId: 3`), no role, and movement options inside a meeting. They do **not** show that the game's real bots are passive, and they say **nothing about game readiness**. The real game payload has not been sent to a live model yet. Do not generalize these five turns.


1. **The request did not match the game's contract, and lacked identity and role.** Strong evidence: comparing the hand-written body with what the game actually sends (payloads captured from its own `aiBody` / `aiDecideBody`, now in `test/payloads/`):

| | Game client (v1) | Live retest body |
|---|---|---|
| Identity | `botId: "<own name>"`, e.g. `"Pink"` | `botId: 3`: the bot did not know who it was |
| Role | First memory line: "You are crew…" / "You are secretly a Saboteur… claimed location…" | Missing: no role |
| Phase | `discussion` / `voting` / `play`, plus `round`, `accused`, `dead` | `discuss` |
| Chat | `{speaker,text}` objects | Plain strings |
| Options | Only on **play**-phase decisions (`ext.event`, `ext.options`), explained by an `EVENT:` memory line | Movement options (`task:Med Lab`, `go:Records`, `wander`) inside a **meeting**, with no meaning given: the model was asked to pick an action that made no sense in that phase |

   The new contract rejects that exact body with `400 bad_request:no_identity` **before** any budget is reserved. It is a test fixture.
2. **The prompt's own escape hatches.** Strong evidence: the previous prompt explicitly offered `"say": "" … to stay silent`, `"vote": … null`, `"beliefs": {} if none` and `"act": … otherwise null`. It also said "Never invent sightings" while the bot had no stated identity. The cheapest valid answer was exactly what came back.
3. **No grounding.** The model got no explanation of the phase (what a discussion turn is for), of the act options, or of who is accused.
4. **Model capability** (8B, fp8). Unverified: it can only be judged once causes 1–3 are fixed, and that needs a live test.

## What changed

- **Request contract** (`src/contract.js`):
  - The game's current **v1** payload is accepted as-is; identity comes from `botId` and role from the role memory line.
  - An explicit **v2** form is also accepted: `{v:2, me:{name, role, partners?}, phase, round, dead, accused, memories, chat, targets, decision?:{event, detail, options}}`.
  - Requests the model cannot act on are refused with **400 before reservation** (they cost nothing):
    - `no_identity`, `no_role`, `phase`, `no_targets`;
    - `options_outside_play`, `play_without_options`.
  - Every option id has a plain meaning, e.g. `kill:Red` = "kill Red now (only if nobody else can see you)".
- **Prompt** (`src/prompt.js`):
  - The system prompt is built per role and phase, at most 858 characters.
  - The situation is rendered as a brief: the bot's name and role, alive and dead players, an "accused: answer it" warning, role notes, its own evidence, chat, the event, and options with their meanings.
  - **No silent escape hatch:**

| Phase | Required | Other rules |
|---|---|---|
| Discussion | `say` (never empty) | Share evidence, answer an accusation, or ask a named player |
| Voting | `vote` (a "suspect" or `"skip"`) | `say` gives the reason |
| Play | `act` (one of the options) | `say` is `""` |

   - Saboteur prompt: never reveal it, never accuse your partner, and keep the account close to the claimed location.
   - The model is **not** offered an "I can't" option.
- **Validation** (`src/turn.js`) has two layers:
  - **Schema** (`schema:*`, unchanged and strict) → `502 bad_model_output`.
  - **Behavior** (`behavior:*`) → an explicit, recognizable fallback: `200 {"unavailable": true, "reason": "behavior:…"}`, never a fake turn. The client should switch that bot to scripted play and can show it. The reasons are:
    - `silent`: no words in `say` during discussion. This is the live retest's output shape.
    - `no_vote`: `null` vote while voting.
    - `vote_belief`: a vote, cast or pre-committed, for someone not marked `"suspect"`.
    - `no_act`: play phase with no action.
    - `self_reveal`: a saboteur says it is one or that it killed.
    - `betrays_partner`: a v2 request listed partners and the turn votes for or suspects one.
    - `model_declined`: the model sent `{"unavailable":true}` (not advertised to it).
  - Play phase: `say` and `vote` are dropped. Nobody hears chat outside a meeting and no vote exists, so nothing is invented.
  - **Not enforced:** naming the bot's own evidence. Per the standing rule, the model owns interpretation of evidence, including withholding it. Instead every accepted turn carries a `grounding` diagnostic: `{evidence: [names in its own evidence], used: [those it actually mentioned, believed, voted for or targeted]}`.
- **Dry-run** replies are built per phase and pass the same validation, which is checked for every real payload.

## Accept vs reject on the real payloads (properties, not strings)

| Scenario | Accepted (example) | Explicit unavailable | Rejected (502) |
|---|---|---|---|
| Witnessed a kill | Names the killer and room, suspects them | Passive turn (`silent`); vote for someone it trusts (`vote_belief`); `model_declined` | — |
| Witnessed a kill, generic line | Accepted, with `grounding.used = []` reported | — | — |
| Accused in chat | Defends with own sighting, questions accuser | Silent; whitespace-only | — |
| Ally (watched a visual task) | Vouches; `beliefs[ally] = trust` | — | Belief about a name not in the game |
| Saboteur | Cover story at the claimed location | `self_reveal`; silent | — |
| No evidence | Honest "didn't see anything" plus a pointed question | Silent | — |
| Voting | Votes the killer with consistent beliefs; `skip` | `no_vote` (incl. the passive turn); `vote_belief` | Vote for the dead victim (not a target) |
| Play kill decision | `kill:Red`, or `wait` (chat dropped) | `no_act` | Invented `kill:Blue` |

All 49 earlier extraction and schema fixtures keep their expectations. Their request was updated to the game's real shape (identity + role line); the two option fixtures now use the play phase.

## Input budget: design (decided here)

**Problem:** the game client packs each AI request to at most **4,000 bytes** (`packBody` in `index.html`, so it also fits the production worker's 4,096-byte body limit). The test worker's first cap, *system prompt + raw body < 4,000*, would have answered real busy meetings with 413.

**Choice:** cap what the **model** receives, not the transport.
- **`MAX_INPUT_CHARS` = 4,000 on the model input:** system prompt + rendered brief, measured after rendering. This keeps the per-call cost bound the cap was for.
- **`MAX_BODY_CHARS` = 24,000 on the raw request:** above the largest body the contract can use (30 chat × 280, 40 memories × 300, 12 targets, 8 options). It only bounds parsing; the model never sees the raw body.
- **No client change is needed:** real game traffic (≤ 4,000 bytes) always passes the transport cap.

**Fitting (`fitMessages`):** the rendered brief is reduced, lowest-value material first, until system + brief < 4,000. Every step leaves a **visible marker in the brief**, and the response tells the caller in `omitted: {chat, public, sightings, votes, other, shortened}`.

| Order | What is reduced | Marker |
|---|---|---|
| 1 | Chat older than the newest 8 that does not mention the bot | "(N older messages omitted to fit)" |
| 2 | Public notes ("Public history…", "In meeting N, X said…", "Meeting N outcome…"), oldest first | "(N older public notes omitted to fit)" |
| 3 | Glimpses ("You glimpsed…"), oldest first | "(N older sightings omitted to fit)" |
| 4 | Long chat lines (except the newest 3) shortened to about 140 chars | "…[shortened]" on the line, and a count in the chat header |
| 5 | Chat down to the newest 4 | "(N older messages omitted to fit)" |
| 6 | Sightings ("You saw … in …"), oldest first | "(N older sightings omitted to fit)" |
| 7 | Own vote records, then other notes, oldest first | "(N older records of your votes omitted to fit)" / "(N older notes omitted to fit)" |
| 8 | Chat down to the newest 1 | "(N older messages omitted to fit)" |

**Never reduced:**
- the bot's identity, role notes, players, dead and the accusation warning;
- protected evidence: "You SAW … kill", a visual task, a vent, tracker, vitals, alibi contradictions, "You were in…", "You last saw…";
- the event and the options with their meanings;
- the newest chat message.

If even that core exceeds the cap, the worker returns `413 {reason: "cannot_fit", size, limit}` **before** any reservation. That is the explicit overflow path, and it is tested with 18 long witnessed-kill lines.

**Why this order:** it follows the classes the game itself writes (`memClasses`) and its own packing order (`packBody` trims old chat first, then public notes and sightings, and keeps role and hard evidence). Messages addressed to the bot are kept longer than others.

**Measured on real and busy payloads:**

| Payload | Model input (chars) | Omitted |
|---|---|---|
| The 7 ordinary captured game payloads | 1,138–1,624 | nothing |
| Busy game payloads (captured from `aiBody`/`packBody` at ~3,830 bytes, round 4–5, 23 memories) | about 3,890 | 5 public notes |
| Synthetic v2 at the protocol limits (12 targets, 30 × 280-char chat, 35 memories) | 3,904 | 20 chat lines, 16 public notes and 5 sightings, with 7 lines shortened. All protected evidence, all 12 players, and the newest and bot-addressed messages are intact |

**Client-side silent loss: fixed on branch `packbody-omit-marker` (Task A; not merged, main untouched).**
- **Before:** `packBody` in `index.html` dropped old chat and notes silently to fit its 4,000 bytes.
- **Now:** once it trims anything, it adds one memory line right after the role lines, for example `Left out to fit: 24 older chat messages, 4 older notes.` (the last-resort path can also add "N role notes shortened" and "N other players not listed").
- **Counts:** exact.
- **Size:** the line is inside the same 4,000-byte check, so requests stay under the production worker's 4,096-byte limit.
- **Scope:** only `packBody` changed.
- **Worker side:** the worker treats that line as protected (`evidenceClass` → `marker`) and never drops it.

## End-to-end chain on the game's real builders (`node test/chain.js`)

**Not a copy of the game code.** `index.html` cannot be imported into Node, since it's a canvas page. Instead the test loads the game file from branch `packbody-omit-marker` in headless Chromium (Playwright, all network blocked) and calls the game's **own** `memClasses` → `aiBody` → `packBody`. The resulting request then goes through the worker's real `fetch` handler (offline Durable Object stubs, dry run). Nothing can drift out of sync. It needs Playwright and `git show`, so it is separate from `test/run.js`.

**Busy state, built in the game:**
- **12 players.** The game itself seats at most 10; two more agents are added to exercise the protocol limit.
- **40 chat lines.** One is an accusation against the bot, sent through the game's own `playerSay`, so it is recorded as a claim the way real play records it.
- **40 memory lines:**
  - 8 witnessed kills;
  - 6 visual tasks and 4 vent sightings;
  - 3 contradictions and 3 vote records;
  - 6 public notes and 6 sightings;
  - plus role and this-meeting lines.

**Results (18/18):**

| Step | Discussion | Voting |
|---|---|---|
| (1) `packBody` output | 3,957 bytes | 3,947 bytes |
| (1) Marker (counts match what was built before packing) | `Left out to fit: 24 older chat messages, 4 older notes.` | same |
| (2) Worker | 200 (no 400/413) | 200 |
| (3) Fitted model input | 3,985 chars | 3,998 chars |
| (4) Protected lines reaching the model verbatim (incl. the kill, the vent, the accusation warning and the client marker) | 23 | 23 |
| (5) Worker-side omissions (each also marked in the brief) | 4 public notes, 3 sightings, 2 chat lines; 1 line shortened | 4 public notes, 1 sighting, 2 chat lines; 1 line shortened |
| (6) Dry-run turn | validates | validates |

The game page raised no errors.

**Play-phase decision:** `aiDecideBody` exists only on branch `ai-driven-1`, which does **not** have the `packBody` change. It was run from that branch: the worker accepted it and a listed action was chosen.

**Findings from the chain:**
- **`aiBody` pre-cap:** `aiBody` keeps only the newest 30 chat lines **before** `packBody` runs (`.slice(-30)`), and that pre-cap is still silent. The marker counts only what `packBody` trims. Fixing it would mean touching `aiBody`, which was out of scope ("packBody only").
- **Accusations:** an accusation that exists only as a raw chat line can be trimmed away by `packBody`; the marker counts it. The game's normal chat path records accusations as claims, and `aiBody` sends the top-accused name in `meeting.accused`. That survives packing, and the worker turns it into the "you are being accused" warning.

## Model routing (free tier only)

`src/providers.js`; no paid APIs or other providers can be called.

**Order:**
1. **Groq free tier, `llama-3.3-70b-versatile`:** only when the optional `GROQ_API_KEY` secret is set.
2. **Workers AI `@cf/meta/llama-3.3-70b-instruct-fp8-fast`:** the default.
3. **Workers AI `@cf/meta/llama-3.1-8b-instruct-fp8-fast`:** only if step 2 errors, times out or returns nothing.

**Fallback rules:**
- A step is skipped or abandoned on: no key, HTTP 429 or any other non-2xx, network error, timeout (15 s per attempt) or an empty reply.
- A reply that is well-formed but useless is **not** retried on the next model, which keeps the cost bounded.

**Deadline (aligned with the game client):**
- All provider attempts must finish within **`REQUEST_DEADLINE_MS` = 10 s**, counted from when the request arrived.
- Each attempt gets only the time left, and no attempt starts with under 1.5 s left.
- The game client (`index.html` on `packbody-omit-marker`) waits `AI_TIMEOUT_MS` = 10 s + 2 s. So the worker always answers before the client gives up, and a reply the worker already paid for is never orphaned.
- `test/run.js` reads that branch's `index.html` and checks the two constants stay in sync.

**Benchmark override:**
- Header `X-Model-Override: 8b | 70b`, honored only behind a valid `X-Test-Key`.
- It forces exactly that one Workers AI model: no Groq and no fallback, so both models answer the same requests.
- Any other value → 400 before any reservation.

**Responses now also carry:**
- `latency_ms`, measured from the request arriving;
- `ms` for each attempt;
- `usage`: token counts the provider returned, numbers only.

**Budget cap:** **12** per mode. One `--compare` run (5 × 8B + 5 × 70B = 10) fits, with 2 spare. Counters still never reset, which is stricter than a daily reset.

**What the caller sees:**
- Every response reports `provider`, `model` and `attempts` (`provider`/`model`/`outcome` for each try).
- The key is never returned.
- With `GROQ_API_KEY` unset nothing changes; that is tested.

**Budget:** one reservation still covers one request, which can make at most 3 provider attempts.

**Cost: not verified here.** The Cloudflare pricing pages could not be fetched from this session. A 70B call uses considerably more neurons than an 8B call. It stays $0 only while total use is within the daily free allocation, so check the current pricing before running many calls. That matters most for the production limits (`AI_ROOM_DAILY_NEURONS` 1,500, `AI_GLOBAL_DAILY_NEURONS` 8,000), which were sized for the 8B model.

**Tests (offline, stubs only):**
- no key → Workers AI 70B, Groq never contacted;
- empty key = unset;
- 70B error → 8B; 70B empty → 8B;
- key set → Groq primary, with the correct request (URL, model, `max_tokens` 400, both messages, bearer header) and Workers AI not called;
- Groq 429, 500, network error, or empty choices → Workers AI;
- everything down → 502 `provider_error` listing all attempts and no key;
- through the worker in real mode: 70B down → validated 8B turn with provenance; all down → 502, reservation kept.

## Client chat pre-cap (branch `packbody-omit-marker`, `af389ac`)

**Change:** `aiBody` still keeps the newest 30 chat lines, but it now passes the exact number it left out to `packBody`. That number is included in the `Left out to fit:` line, so every chat line is either sent or counted. The chain test measures this: a 59-line meeting gives `Left out to fit: 53 older chat messages, 8 older notes.`, matching exactly.

**Worker-side counterpart:** `normalizeRequest` used to cap chat at 30 lines and memories at 40 without counting.
- Memories are now allowed up to 120 lines. The game can send about 43, all memory classes at their caps plus the marker.
- Whatever normalization trims is counted in the same visible "omitted" markers.
- This is tested with 45 chat lines and 130 memory lines.

## 8B vs 70B benchmark (`smoke_live.js --compare`): prepared, rehearsed offline

**`--compare`** runs the same 5 game-built meetings twice, first with `X-Model-Override: 8b` and then with `70b`, and prints:
- each reply's `say`, `vote`, `beliefs`, `plan`, `act` and `grounding`;
- `provider`, `model`, `attempts` and `usage`;
- server latency and round-trip time;
- a side-by-side table with per-model totals.

**Offline rehearsal (no flags besides `--compare`):** the worker runs in real mode against a **stub** AI binding that simulates latency and usage, with all network blocked.
- Result: 10/10 valid turns, each with the forced model, latency and usage reported; budget 10/12 after the run.
- The stub's numbers are not measurements.

**Live:**
- `WORKER_URL=… TEST_KEY=… HOST_TOKEN=… node test/smoke_live.js --live --compare`: 10 calls.
- `--live` alone: the 5 default-routed calls.
- Not run: no credentials or deployed worker in this session.

## Live smoke test (5 calls): prepared, not run

**Script:** `test/smoke_live.js` builds 5 meetings with the game's **real** `aiBody` + `packBody` (`packbody-omit-marker` build) and sends them through the worker:
1. crewmate witnessed a kill;
2. crewmate saw a vent exit;
3. crewmate falsely accused (has a visual-task alibi);
4. saboteur deflecting right after its kill;
5. voting tiebreak between two accused players.

**Offline rehearsal:** all 5 are accepted (200, 1,074–1,517 bytes, nothing omitted).

**Not run live: blocked.** This session has no Cloudflare credential and no deployed test worker; the earlier one was deleted after the last retest.

**To run it:**
- deploy `relay-test/` with `DRYRUN = "0"` and `TEST_KEY` set (optionally `GROQ_API_KEY`);
- run `WORKER_URL=… TEST_KEY=… HOST_TOKEN=… node test/smoke_live.js --live`;
- it sends exactly 5 sequential requests and prints each reply.

**Output content:** the worker returns the **validated** turn fields (`say`, `vote`, `beliefs`, `plan`, `act`) plus `provider`/`model`/`attempts`/`grounding`/`omitted`. A rejected reply comes back as a reason code and shape facts, never the model's text; that is unchanged policy.

## Known gaps / needs a future live test

- **Whether the model now produces useful turns:** non-empty, grounded, consistent. Measure:
  - the share of `200` turns vs `unavailable` (with reasons) vs `502`;
  - the `grounding.used` rate when evidence is present;
  - whether voting turns pick consistent targets.
- **Input fitting:** the omission markers (worker and client) are visible to the model, but whether this model handles them well is untested.
- **Model quality at 70B:** untested live, both on Groq and on Workers AI. So is the real neuron cost per call.
- **The live-proof gap:** everything above is offline. No real game payload has been sent to a live model yet. Whether real bots then give useful, grounded, consistent turns can only be shown by a live test, which is not approved and was not run.
- **Unverified prompt effects:** whether this model follows the per-phase rules, whether `beliefs` stays within 6 entries, and whether saboteur cover stories stay plausible.
- **Truncation:** at `max_tokens` 400 with the richer prompt, truncation is still possible and would show as `extract:unbalanced`.
- **Not attempted:** JSON mode / `response_format` (untested; a failure would still spend a reservation).

# Investigation: saboteur shown DEAD with no kill, body, or ejection

**Report.** In a joint playtest, a saboteur showed as DEAD on another player's meeting roster. Nobody saw a kill, no body was reported, the previous vote tied (so nobody was ejected), and the saboteur's own tab showed no death banner.

## What the code allows (verified on main 75267ed)

- **Host-side death.** `alive=false` is written in only two places: `doKill` (victim) and `applyEject`. Every kill path checks `!imp` against the host's own flags:
  - the bot target choice in `chooseTarget`
  - the host player's target in `computeTargets` (G.killT)
  - the remote `'kill'` action in `hostAction`

  On the host, `imp` is only written in `newGame`. `applyPriv` and the `sn.end` block in `applySnap` also write it, but they only run on clients (`onNet` sends a host's messages to `hostRecv`). So the host cannot kill a saboteur, and can mark one dead only by an actual ejection. `tally` handles ties correctly: `ej` stays null.
- **A client's roster** reads `a.alive` from snapshot row *i*, where *i* is the position in the host's `G.agents`. The names next to those rows come only from the `'start'` event (`clientStart`), which the host sends once per round. Nothing re-sends the agent list during a round.

So for the observer to see "X DEAD" while the host has X alive, the names on the observer's screen must be out of step with the snapshot rows. Or the observer missed state changes entirely.

## Most plausible mechanism: a client kept a stale agent list (misaligned roster)

If a client misses a `'start'`, it keeps the previous agent list for the whole round. It then applies the new round's alive bits by index under the old names and colours. Ways a start can be missed:

- **A second START.** Before this branch, `hostStart` had no re-entry guard, so a double activation re-rolled every seat and role. Clicks were flaky on desktop at the time (#12).
- **A dropped relay message.** For example, the relay rejected a message as `rate_limited`. The client only logs that error; nothing retries.

Bot seats get new random colours every round. Human seats move when the human set changes between rounds. The dead seat at index *i* is then drawn under someone else's name. The real person at that index is alive on the host, so their own tab shows nothing.

**Replay.** The playtest-invariants test reproduces this with a double START where the client loses the second `start`: 7 of 10 roster names were misaligned on the client for the whole round. Kill and roles stay correct, because priv is re-sent every 0.5 s. Names and the DEAD flags drawn next to them do not recover.

**Fix (no change to kill or eject logic):**
- `hostStart` ignores re-entry.
- Each round has an epoch id, sent in `'start'` and in every snapshot.
- A client with a list from another epoch skips the snapshot and sends `'resync'`; the host re-sends the agent list and priv.

## Contributing defects found and fixed

1. **Ghost viewers' snapshots were silently dropped.**
   - `filterSnap` adds all meeting lines (including ghost lines) and the round's ghost chat for dead viewers, after `buildSnap` has already trimmed the snapshot to 14.5k.
   - A chat-heavy meeting produced a 25k snapshot. `rawSend` returns false over 16k, so the ghost's screen froze while everyone else was in the meeting.
   - An observer in that state misses results and ejections, then later sees a DEAD flag "from nowhere". Fixed: the snapshot is trimmed again after those additions.
2. **Duplicate seat per connection.** If the relay's player list ever contained the same clientId twice, two seats would share one connection. Priv messages for both seats would alternate on that client, and the second seat would stand frozen and could be killed. `hostStart` now gives one seat per clientId. Whether the relay can actually produce this cannot be checked from the client repo; the relay was not touched.

## Not reproduced

I could not reproduce the exact session headlessly. A live check is needed: if it recurs, look in the client console for `NET.epochMiss`, which increments each time a client detects a stale list and resyncs.

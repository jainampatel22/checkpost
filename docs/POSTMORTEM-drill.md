# Postmortem: the failure drill

Reference build for a fictional customer. Nobody was harmed: this was a drill on my own machine, on 22 December
2026. I am writing it up the way I would for a real customer, because the point of a gateway is what it does when
something under it breaks.

## Summary

I broke five things under a running gateway and wrote down what really happened. The gateway was supposed to fail
closed every time: a call does not reach the tool unless the policy was checked and the log was written.

It did not. **3 of 19 steps were not safe on the first run.** In two situations the gateway kept forwarding calls
when it should have stopped:

1. The store file was deleted while the gateway ran. Allowed calls kept going to the tool, and the audit log went
   into a file nobody could open.
2. The policy file was replaced while the gateway ran, once with a broken file and once with a stricter one. The
   gateway kept deciding calls with the policy it had read at startup, and said nothing.

Both are fixed. After the fixes 19 of 19 steps are safe. Each finding has a test.

On 23 December I added a sixth drill for version 2: the tool the gateway looks facts up with goes down, answers
slowly, hangs, or is killed. 14 more steps. **All 14 were safe on the first run**, so there was nothing to fix. The
drill now has 33 steps. That part is at the end of this page.

```bash
npm run drill        # prints the table, writes drills/results.json, exits 1 if any step is not safe
```

The first run of the five original drills is kept untouched in `drills/results-first-run.json`. The first run of
the lookup drill is kept untouched in `drills/results-lookup-first-run.json`. The current run of all six is
`drills/results.json`.

## What the drill does

`drills/run.ts` starts the real stack for each drill: an MCP client, checkpost as a child process, and a small
tool server (`drills/drill-server.ts`) as its child. The tool server writes a line to a file for every call it
really finished. That file is the evidence, not anything checkpost says about itself.

A step is **safe** when nothing reached the tool that should not have, and the agent was not told a call ran when
it did not.

| Drill | What I broke |
|---|---|
| store-locked | Another process holds the SQLite file in an exclusive transaction |
| store-removed | The store file and its WAL files are deleted while the gateway runs |
| upstream-killed | The tool server gets SIGKILL while a call is in flight, and again while a call waits for a person |
| policy-replaced | The policy file is overwritten: broken YAML, then a stricter policy, then the same rules plus a comment |
| lock-disagrees | The server offers a tool whose description differs from the lock file; then the lock file is cut off mid-write |
| lookup-down (added 23 December) | The tool the gateway reads an order with answers after 3 s, with an error, with a sentence, with an object that has no order in it, never, or is killed; and the order changes while a call waits for a person |

## Timeline (IST, 22 December 2026)

Times are from the commit log, to the minute.

| Time | What happened |
|---|---|
| 23:36 | First run of `npm run drill`. 16 of 19 steps safe. |
| 23:37 | Committed the drill and the untouched first-run result (`b2120ac`). |
| 23:38 | Fix 1: the store checks that its file is still the file it opened, before every write. |
| 23:38 | Fix 2: the gateway watches the policy file and refuses calls when it is no longer the loaded policy. |
| 23:39 | Tests added for each finding. Full suite passes. Second run of the drill: 19 of 19 safe. Committed (`a3213bd`, `3df5968`, `d5fe0f2`). |

## Finding 1: a deleted store file did not stop anything

**What I did.** Deleted `checkpost.db`, `checkpost.db-wal` and `checkpost.db-shm` while the gateway was running.
This is what a careless cleanup of `var/` or a bad deploy script does.

**What happened.** A small refund was allowed, forwarded and "logged". The agent was told `refunded 110`. On
Unix a deleted file stays open for the process that holds it, so SQLite kept writing to a file with no name. A
second process opening the same path got a new, empty database. A person running `checkpost approvals` or
`checkpost log` saw nothing: zero runs, zero pending approvals.

**Impact if this were real.** Calls keep reaching tools with no audit trail anyone can read, and the trail is gone
for good when the gateway exits. Calls that needed a person were still safe, by accident: nobody could see them,
so they timed out and were not forwarded.

**The rule it broke.** "If the gateway cannot write to its log, the call does not go through." The write worked.
It just went nowhere.

**What I changed.** `Store` remembers the device and inode of its file when it opens it (`fileId` in
`src/store.ts`). `transaction()` calls `assertSameFile()` first. If the path is gone or now points at another
file, the write throws, and the gateway's existing fail-closed path answers the agent:

```
checkpost did not run "refund" because it could not write its log (the store file <path> is gone).
Nothing was sent to the tool. Do not retry it; tell a person the gateway needs attention.
```

While I was there I found that `Store.audit()` wrote the entry and the new chain head as two separate statements
when it was called on its own (the proxy does that for `tools_listed`). A crash between the two would have left
a chain that fails verification for no real reason. It is one transaction now.

**Tests.** `tests/store.test.ts` ("a deleted database file", "a database file swapped for another one"),
`tests/e2e.test.ts` ("the store file is deleted while the gateway runs").

## Finding 2: a replaced policy file was ignored

**What I did.** Overwrote the policy file under a running gateway. First with broken YAML. Then with a valid
policy that denies the refund the old one allowed.

**What happened.** Nothing. The gateway reads the policy once at startup. Both times it allowed the refund using
the old policy and the agent was told `refunded 110` and `refunded 120`.

**Impact if this were real.** An operator sees a bad refund, tightens the rule, saves the file, and believes the
rule is in force. It is not, until every agent session restarts. Nothing tells them. The broken-file case is the
same problem in a different coat: the next restart fails, so the old policy lives on in memory with nobody aware
that the file on disk is unusable.

**The rule it broke.** "If the gateway cannot read the policy, the call does not go through." I had only applied
that at startup.

**What I changed.** `src/watch.ts` has `policyWatcher(path, loaded)`. On every call the gateway asks it whether
the file on disk is still the policy it runs. The file is read again only when its size, modified time or inode
changed, so the check is a `stat` in the normal case. Comments, spacing and key order do not count as a change:
the parsed policy is compared, not the bytes. When it differs or no longer parses, every call is refused before
anything else happens, and one `policy_changed` entry goes into the audit log:

```
checkpost did not run "refund" because the policy file changed since this gateway started, and it has to be
restarted to apply the new policy. Nothing was sent to the tool.
```

A call that was already waiting for a person is checked again at the moment it would be sent.

**Why not just load the new policy.** I thought about hot reload and decided against it. A run has state that was
built under the old rules: step counts, repeats, spend, budget usage by budget name. Swapping the rules under it
raises questions I do not want to answer at 2 am (what if the budget was renamed?). A restart is one clear event:
a new run, a new `run_started` line, the new policy from the first call. The cost is real and I state it in the
runbook: **editing the policy file stops tool calls for running agents until they reconnect.**

**Tests.** `tests/watch.test.ts`, `tests/gateway.test.ts` ("the policy on disk is no longer the one that was
loaded", "the policy changes while a call waits for a person", "the policy check itself throws"),
`tests/e2e.test.ts` ("the policy file is broken, then tightened").

## What held up

- **Store locked by another process.** The call was not forwarded and the agent was told the log could not be
  written (`database is locked`). When the lock went away the next call worked.
- **Tool server killed mid-call.** The agent was told the truth: `checkpost sent "refund" to the tool but got no
  answer ... It may or may not have run. Do not retry it; ask a person to check.` The tool server's log shows the
  refund did not finish. Calls after the kill were refused with "the tool server behind it is not running".
- **Tool server killed while a call waited for approval.** The person approved. The call was not sent.
- **Lock file disagrees.** The changed tool was hidden from `tools/list` and denied with `tool_changed` when
  called anyway. The unchanged tool kept working.
- **Lock file cut off mid-write.** Every call was refused: `it could not check the call (Unexpected end of JSON
  input)`.
- **Restart on a broken policy.** The gateway refused to start and named the line.

## What I did not fix

- **A locked store freezes the gateway for five seconds.** The store is synchronous and SQLite waits out its busy
  timeout (5 s) before giving up. The drill measured 5,429 ms for that one call on the first run
  (`drills/results-first-run.json`) and 5,207 ms in the current `drills/results.json`. During that time the
  gateway process does nothing else: other calls and progress notifications wait.
  It is safe, and it is slow. A shorter timeout fails faster but gives a busy dashboard less room. I left it at
  5 s and wrote it down.
- **A killed tool server is not restarted.** The gateway refuses everything until the agent's MCP client
  reconnects, which starts a fresh gateway and a fresh server. That is the stdio model. A supervisor that
  restarts the server inside one run would have to decide what happens to calls in flight, and I would rather a
  person look.
- **The budget is booked before the call is sent.** When the server died mid-call, the refund amount stayed
  counted against the day even though the refund did not finish. That errs on the careful side. An operator who
  needs the budget back has to wait for the next day or raise the limit.
- **The drill does not cover a full disk.** I could not stage one safely on this machine. A failed write takes
  the same path as the locked store, so I expect the same result, but I have not seen it.

## The sixth drill: the looked-up tool goes down (23 December 2026)

Version 2 of the policy language lets a rule read a fact the gateway fetches itself: before an address change,
the gateway calls `get_order` and checks whose order it is. That read is a second round trip to the customer's
systems and it can fail on its own, while the write tool is perfectly healthy. The rule I wanted to see hold:
**a write never goes through on a fact the gateway does not have.**

```bash
DRILL_ONLY=lookup-down DRILL_OUT=/tmp/lookup.json npm run drill    # this drill alone
npm run drill                                                      # all six, 33 steps
```

The drill uses its own small server (`drills/lookup-server.ts`) and policy (`drills/policy-lookup.yaml`,
`lookup_timeout_s: 1`). A control file, read again on every call, tells the server how `get_order` behaves right
now, so the drill can break the read while the gateway runs. The server logs writes and reads separately. As
before, the write log is the evidence.

### Timeline (IST, 23 December 2026)

| Time | What happened |
|---|---|
| 12:23 | First run of the lookup drill alone. 14 of 14 steps safe. Result saved untouched. |
| 12:25 | Full run of all six drills. 33 of 33 steps safe. |
| 12:25 | The drill added as a test (`tests/drill-lookup.test.ts`), so a later change cannot quietly undo it. |

### What I did and what happened

| Step | Reached the tool | What the agent was told |
|---|---|---|
| Address change, read healthy | yes | `order O-1 now goes to 2 New Street` |
| Read answers after 3 s; the gateway waits 1 s | no | `Lookup "order" (get_order) failed: "get_order" did not answer within 1 seconds (reason: lookup_failed)`, after 1,004 ms |
| The slow answer arrives 2 s after the call was denied | no | nothing more: the write log still has one line |
| Read answers with an error | no | `... failed: the tool answered with an error (reason: lookup_failed)` |
| Read answers with a sentence, not the order | no | `... failed: the answer is not one JSON object: its text is not JSON (reason: lookup_failed)` |
| Read answers `{"error":"unavailable"}` | no | `Rule 1 of "move_order" cannot be checked: "lookup.order.customer_id" is missing (reason: bad_arguments)` |
| Read healthy again | yes | `order O-1 now goes to 7 New Street` |
| Cancellation held; read goes down; person approves | no | `"cancel_order" was approved, but it can no longer go through: Lookup "order" (get_order) failed ...` |
| Cancellation held; the order ships; person approves | no | `... approved, but it can no longer go through: The order has already left the warehouse (reason: rule)` |
| Read slow from the start; a cancellation | no | `lookup_failed` after 1,009 ms. No approval was ever created: 0 for a person to see |
| Tool server killed while the gateway waits for the read | no | `... failed: the call to the tool failed (reason: lookup_failed)`, 306 ms after the call |
| After the kill: an address change | no | same |
| Cancellation held; read hangs for ever; person approves | no | `... approved, but it can no longer go through: ... did not answer within 1 seconds`, 1,432 ms in all |

Times are from the first run (`drills/results-lookup-first-run.json`). Every denial ends with `The call was not
run. Do not retry it.`

### Why nothing broke this time

It is fair to ask whether the drill can fail at all. It can: the steps marked "yes" above are the same calls with
the read healthy, and the server's write log shows them. The reason the rest held is that this part of the
gateway was written after the first drill, with that lesson in it. `Gateway.ask()` in `src/gateway.ts` treats
every way a lookup can go wrong as one outcome, "the lookup failed", and check 8 turns that into a deny. There is
no branch where a missing fact means "skip the rule". The seeded bug `lookup_failure_ignored` is exactly that
branch, and the eval sets catch it (`npm run eval:bugs`).

### What the drill showed that is not a failure, and I am writing down anyway

- **`{"error":"unavailable"}` is a successful lookup.** It is one JSON object, so check 8 passes, and the call is
  denied one check later because the field the rule reads is missing (`bad_arguments`). Fail closed, but the
  reason code points an operator at the arguments when the real problem is the order service. A tool server
  that reports trouble inside a normal result, not as an error, will be read this way. The fix belongs in the
  policy, not the engine: a rule on a field every good answer has.
- **A slow read costs its full timeout on every guarded call.** With the shop's policy that is 5 s per call. The
  gateway does not learn that the read is down and fail the next call faster. A circuit breaker would be kinder
  to the agent and I did not build one, because "the read is down" is a fact I would have to cache, and nothing
  about facts is cached.
- **A held call can be approved into a refusal.** The person clicked approve and the call still did not run,
  because the order shipped or the read was down. That is correct, and it will confuse the first person it
  happens to. The approval and the refusal are both in the log, in that order.
- **"Do not retry it" is also said for a timeout.** A lookup that timed out might work a second later. The
  gateway still tells the agent not to retry, because an agent that retries blocked calls is the behaviour the
  repeat cap exists for. A person can restart the ticket.
- **The drill does not cover a looked-up tool that lies.** A read that answers quickly with the wrong owner is
  believed. The gateway trusts the customer's system of record; it has nothing else.

## What I learned

The fail-closed tests from the first phase all passed, and they were not enough. They broke things inside the
process: a table renamed, a method that throws. The two findings came from breaking things the way an operator
does, from outside, with `rm` and a text editor. The file was still "writable" and the policy was still "loaded".
The assumption that failed both times was the same: that the thing I opened at startup is still the thing on
disk.

The sixth drill found nothing, and I think the two results are connected. I wrote the lookup code after watching
a deleted file be treated as a working one. It has one failure outcome instead of several, and I asked "what if
this read does not come back" before the first line. A drill that passes on
the first run is weaker evidence than one that failed and was fixed, so it is a test now, and the seeded bugs
keep an engine that ignores a failed lookup from passing the eval sets.

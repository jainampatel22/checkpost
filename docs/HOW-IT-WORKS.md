# How it works

One page for reading the code. It follows one refund from the agent to the tool and back: a refund of 900 on
order PC-5003, by the `support-bot` agent, under `config/peepal-cart.yaml`. That refund is held for a person,
approved, and then sent.

Reference build for a fictional customer (Peepal Cart). Line numbers move, so this page uses file and function
names.

```
agent's MCP client
      |  tools/call create_refund {order_id: "PC-5003", amount: 900}        (stdio)
      v
src/proxy.ts      wire() -> CallToolRequestSchema handler
      v
src/gateway.ts    Gateway.call()
      |-- src/engine.ts   decide()            pure: the 14 checks           -> hold (check 13)
      |-- src/store.ts    recordCall()        SQLite + audit entry
      |-- hold()          createApproval()    then waitForAnswer() polls the store
      |                         ^
      |                         |  src/cli.ts answer()  or the dashboard:  Store.decideApproval()
      |-- src/run.ts      onApproval()        caps checked again
      |-- send()          one transaction: checkCaps, book the budget, "call_forwarded"
      v
the real tool server (examples/peepal-cart-server.ts)   create_refund runs here, once
      |
      v  result -> src/redact.ts -> store.updateCall("call_finished") -> back to the agent
```

## 0. Startup

`src/bin.ts` is the only file that touches the real process. It calls `main()` in `src/cli.ts`.

With no subcommand, `main()` runs `runProxy()`:

1. `loadPolicyFile()` in `src/policy.ts` reads the YAML and validates it with the zod schema (`policySchema`),
   then `crossCheck()` looks for things the shape cannot catch: a budget for an unknown tool, a redact pattern
   that matches the empty string. Any problem throws `PolicyError` with the path of each one. Nothing starts.
2. `lockReader()` in `src/pin.ts` reads `checkpost.lock.json`. A lock file that cannot be parsed stops it here.
3. `new Store(path, redactor)` in `src/store.ts` opens SQLite and creates the tables (`SCHEMA`).
4. `startProxy()` in `src/proxy.ts` starts the real server as a child process (`connectUpstream()`), then `wire()`
   starts a run (`store.startRun()`), lists the server's tools (`visibleTools()`), builds a `Gateway`, and
   connects the agent side on stdin and stdout.

`visibleTools()` is why the agent never sees `run_query`: a tool is shown only if the policy names it, the
agent's patterns match it, and its hash matches the lock (`isChanged()`).

## 1. The call arrives

The agent's client sends `tools/call`. The `CallToolRequestSchema` handler in `wire()` turns it into
`gateway.call({ tool: "create_refund", args: { order_id: "PC-5003", amount: 900 } }, { signal, progress })`.

`Gateway.call()` in `src/gateway.ts` never throws. Whatever goes wrong, the agent gets a tool result.

## 2. The decision

`Gateway.call()` first asks `stalePolicy()` whether the policy file on disk is still the one it loaded
(`policyWatcher()` in `src/watch.ts`). Then `loadDayBudgets()` reads today's budget usage from the store, because
other runs share it. "Today" is `dayOf(new Date(), policy.timezone)`.

Then the decision itself: `decide(policy, agent, state, call, toolChanged)` in `src/engine.ts`. It is a pure
function. For this call:

| Check | Result |
|---|---|
| 1 to 3 | `support-bot` is in the policy, so is `create_refund`, and the agent's patterns include it |
| 4 | The tool's definition matches the lock |
| 5, 6 | First call of the run, never made before |
| 7 | `checkArguments()` evaluates every condition of every rule with `evaluate()` in `src/conditions.ts`. `amount` is the number 900, so all three rules can be evaluated. `budgetValue()` accepts 900 for the budget |
| 8 | `strictest()` finds no matching rule: 900 is not `lte 500`, not `gt 20000`, not `lte 0` |
| 9, 10 | `checkCaps()`: the tool costs nothing; the day's refunds so far plus 900 is under 5,000 |
| 11, 12 | No rule matched |
| 13 | `fromRules()`: the tool is `irreversible` and no rule matched, so **hold**, reason `irreversible_default` |

`afterAttempt()` then counts the step and the repeat, whatever the decision was.

## 3. Logged before anything else happens

`store.recordCall()` writes the call and the verdict to the `calls` table and appends a `call_decided` entry to
the audit log, in one transaction. The arguments go through the redactor first (`makeRedactor()` in
`src/redact.ts`).

Every audit entry carries the hash of the entry before it (`entryHash()` in `src/audit.ts`). `Store.audit()`
reads the head, writes the entry, and moves the head, in one transaction.

If this write fails, `Gateway.call()` returns `failClosed(...)` and the call goes nowhere. `Store.transaction()`
also refuses to write when the database file was deleted or replaced (`assertSameFile()`).

## 4. Held

The decision is hold, so `Gateway.hold()` runs:

1. `store.createApproval()` inserts a row in `approvals` with status `pending` and an expiry time, moves the call
   to status `waiting`, and appends `approval_requested`.
2. `waitForAnswer()` loops: sleep `pollMs` (500 ms by default), send a progress notification if the client asked
   for one, read the approval row again. It leaves the loop when the row is no longer `pending`, when the agent
   cancelled (`ctx.signal`), or when `approval.timeout_s` is up. On timeout it calls
   `store.closeApproval(id, "timeout")`.

The gateway and the person never talk to each other. They both talk to the SQLite file.

## 5. A person answers

In another terminal: `checkpost approve ap_1a2b3c4d`. That is `answer(true)` in `src/cli.ts`, which opens the
same file and calls `store.decideApproval(id, { approve: true, by, note, edit })`. The dashboard's approve button
calls the same method.

`decideApproval()` first runs `expireStale()`. An approval whose time is up cannot be answered. Otherwise it sets
the status to `approved` and appends `approval_approved`.

## 6. Checked again, then the point of no return

`waitForAnswer()` sees `approved` on its next poll. Back in `hold()`:

1. `loadDayBudgets()` again. Another run may have used the budget while this call waited.
2. `onApproval()` in `src/run.ts`. With no edit it runs `checkCaps()` (checks 9 and 10). With an edit it applies
   the JSON merge patch (`applyEdit()`) and runs `checkArguments()` (checks 7 to 10) on the edited arguments. An
   edit the policy would deny is refused and the call ends with status `refused`.
3. `send()`.

`send()` is the only place a call leaves the gateway. In one store transaction it reads the day's budgets once
more, runs `checkCaps()` one last time, books the 900 against `refunds-per-day` (`store.addUsage()`), and writes
`call_forwarded`. Only after that commit does it call `forward()`.

That order matters. Two gateways on the same store cannot both spend the last 900 of the budget: the transaction
is `BEGIN IMMEDIATE`, so the second one waits and then sees the first one's booking.

## 7. The tool runs

`forward` was given to the gateway by `wire()`: it is `upstream.callTool(...)` on the MCP client connected to the
real server. `examples/peepal-cart-server.ts` runs `create_refund`, records the call in its own log (`ran()`), and
answers.

## 8. Back to the agent

The result goes through the redactor, then `store.updateCall(callId, "call_finished", ...)` stores it and appends
the audit entry. The redacted result is returned to the agent.

If the tool server died mid-call, the agent is told the call "may or may not have run". If the result cannot be
logged, the result is withheld and the agent is told the tool ran. The gateway never invents a result.

## The other two decisions, briefly

- **Allow** (a refund of 95): `decide()` returns allow at check 12, and `Gateway.call()` goes straight to
  `send()`.
- **Deny** (a refund of 45,000): `decide()` returns deny at check 8. `recordCall()` stores it with status
  `blocked` and `blocked()` builds the error result. `send()` is never reached.

## Shadow mode

Same path, one difference in `Gateway.call()`: when `policy.mode` is `shadow`, every call goes to `send()`
whatever the verdict, and `send()` skips `checkCaps()`. The verdict is still logged, which is how a row can say
`decision = 'deny'` with `status = 'forwarded'`.

## Where the tests are

| To see | Read |
|---|---|
| Each of the 14 checks and their order | `tests/engine.test.ts` |
| A held call arriving once, only after approval | `tests/e2e.test.ts`, "hold" |
| Every fail-closed path | `tests/gateway.test.ts`, "fail closed" |
| The same flow as data | `evals/dev/07-approvals.json` |

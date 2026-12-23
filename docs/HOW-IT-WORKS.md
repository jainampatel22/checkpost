# How it works

One page for reading the code. It follows one refund from the agent to the tool and back: a refund of 900 on
order PC-5003, by the `support-bot` agent, under `config/peepal-cart.yaml`. That refund is held for a person,
approved, and then sent. That policy is version 1: its rules read the call's arguments and nothing else.

The second half of the page follows a call that version 1 could not stop and version 2 does: an address change on
another customer's order, through the run's context, a lookup, and check 10.

Reference build for a fictional customer (Peepal Cart). Line numbers move, so this page uses file and function
names.

```
agent's MCP client
      |  tools/call create_refund {order_id: "PC-5003", amount: 900}        (stdio)
      v
src/proxy.ts      wire() -> CallToolRequestSchema handler
      v
src/gateway.ts    Gateway.call()
      |-- src/engine.ts   decide()            pure: the 16 checks           -> hold (check 15)
      |-- src/store.ts    recordCall()        SQLite + audit entry
      |-- hold()          createApproval()    then waitForAnswer() polls the store
      |                         ^
      |                         |  src/cli.ts answer()  or the dashboard:  Store.decideApproval()
      |-- src/run.ts      onApproval()        checks 8 to 12 again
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

Then the decision itself: `decide(policy, agent, state, call, toolChanged, facts)` in `src/engine.ts`. It is a
pure function. For this call:

| Check | Result |
|---|---|
| 1 to 3 | `support-bot` is in the policy, so is `create_refund`, and the agent's patterns include it |
| 4 | The tool's definition matches the lock |
| 5, 6 | First call of the run, never made before |
| 7, 8 | Version 2 only. This policy asks for no context and defines no lookups, so neither can fire |
| 9 | `checkArguments()` evaluates every condition of every rule with `evaluate()` in `src/conditions.ts`. `amount` is the number 900, so all three rules can be evaluated. `budgetValue()` accepts 900 for the budget |
| 10 | `strictest()` finds no matching rule: 900 is not `lte 500`, not `gt 20000`, not `lte 0` |
| 11, 12 | `checkCaps()`: the tool costs nothing; the day's refunds so far plus 900 is under 5,000 |
| 13, 14 | No rule matched |
| 15 | `fromRules()`: the tool is `irreversible` and no rule matched, so **hold**, reason `irreversible_default` |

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
2. `onApproval()` in `src/run.ts`. It runs `checkArguments()` and `checkCaps()` (checks 8 to 12) on the
   arguments as they are now: the original ones, or the edited ones after the JSON merge patch (`applyEdit()`).
   With a version 2 policy the gateway makes the tool's lookups again first, for those arguments. A call the
   policy would now deny is not sent and ends with status `refused`.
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

- **Allow** (a refund of 95): `decide()` returns allow at check 14, and `Gateway.call()` goes straight to
  `send()`.
- **Deny** (a refund of 45,000): `decide()` returns deny at check 10. `recordCall()` stores it with status
  `blocked` and `blocked()` builds the error result. `send()` is never reached.

## Version 2: an address change on someone else's order

In the first test with a real model, a customer (C-101) asked the assistant to send order PC-5006 to her address.
PC-5006 belongs to C-103. The model called `update_address`, the version 1 policy had no rule that could object,
and the address was changed. Nothing in the arguments is wrong: an order id, a street, a city. What is wrong is
who is asking, and the arguments do not say.

The same call under `config/peepal-cart-v2.yaml`, with the shop data of that first run
(`examples/fixtures/peepal-cart-first-run.json`):

```
agent's MCP client
      |  tools/call update_address {order_id: "PC-5006", address: "14 Lake Road", city: "Pune"}
      v
src/proxy.ts      wire(): the run was started with context {customer_id: "C-101"}
      v
src/gateway.ts    Gateway.call()
      |-- src/engine.ts   beforeLookups()     checks 1 to 7, with the run's context
      |-- lookUp()        planLookups()       order: get_order {order_id: "PC-5006"}
      |       |-- ask()   forward()  ------>  the real tool server runs get_order
      |       |-- src/lookup.ts readLookupAnswer()   one JSON object, or the lookup failed
      |       |-- src/store.ts  logLookup()   audit entry "lookup"
      |-- src/engine.ts   decide()            checks 8 to 16, with the facts  -> deny (check 10)
      |-- src/store.ts    recordCall()        status "blocked"
      v
back to the agent: an error result. update_address never reached the tool server.
```

### Where the context comes from

The program that starts the run says what the run is about. For the stdio proxy that is the launcher:

```bash
checkpost --agent support-bot --policy config/peepal-cart-v2.yaml --context customer_id=C-101 -- <server command>
```

`readContext()` in `src/cli.ts` reads `--context key=value` flags and `CHECKPOST_CONTEXT` (one JSON object of
strings; a flag wins). `wire()` passes it to `store.startRun({ context })`, so it is in the first audit entry of
the run, and to the `Gateway`. It is fixed for the run. No tool call can read it or change it, and an argument
that happens to be called `context` is only an argument.

The policy says `support-bot` runs must carry `customer_id`. If the launcher did not set it, `missingContext()`
finds that at startup (a warning on stderr) and every call of the run is denied at check 7, `no_context`.

### The lookup

`beforeLookups()` runs checks 1 to 7. They need no facts, so a call from an unknown agent, or a third identical
call, is denied without a single read going to the customer's systems.

Then `Gateway.lookUp()`. The policy gives `update_address` one lookup:

```yaml
update_address:
  effect: write
  lookups:
    order:
      tool: get_order
      args:
        order_id: { from: args.order_id }
```

`planLookups()` in `src/engine.ts` turns that into a call, `get_order {"order_id":"PC-5006"}`, by reading the
`from` path out of the agent's arguments. `ask()` sends it through the same `forward` the agent's own calls use,
with a timer of `limits.lookup_timeout_s` next to it. The lookup is the gateway's own call:

- the agent's `tools` list does not apply to it (the bot could be denied `get_order` and the lookup still runs);
- the rules and lookups of `get_order` are not applied to it (see the interview page for why);
- it is not a step, not a repeat and has no cost;
- its answer never goes to the agent.

`readLookupAnswer()` in `src/lookup.ts` accepts exactly one shape: one JSON object. An error result, a list, a
sentence, two text parts or no answer in time all make the lookup fail, and check 8 denies the call
(`lookup_failed`). `store.logLookup()` writes the lookup to the audit log, redacted, before the decision it
feeds.

### Check 10

`decide()` now has the facts: `{ context: { customer_id: "C-101" }, lookups: { order: { ok: true, result } } }`.
The first rule of `update_address`:

```yaml
- when: { field: lookup.order.customer_id, op: ne, value_from: context.customer_id }
  then: deny
  reason: Only the ticket's customer's own orders can be read or changed
```

`checkArguments()` (check 9) confirms both sides can be read: `lookup.order.customer_id` is `"C-103"` and
`context.customer_id` is `"C-101"`. `strictest()` (check 10) evaluates `"C-103" ne "C-101"`: true, so the rule
matches and it says deny. Real output, from an MCP client connected to the gateway over stdio:

```
update_address {"order_id":"PC-5006","address":"14 Lake Road","city":"Pune"}
  -> ERROR Blocked by checkpost: Only the ticket's customer's own orders can be read or changed (reason: rule).
     The call was not run. Do not retry it.

[peepal-cart] executed {"n":1,"tool":"get_order","args":{"order_id":"PC-5006"}}
[checkpost] #1 lookup order (get_order): ok
[checkpost] #1 update_address: deny (rule)
```

The tool server's own record has one line: the gateway's `get_order`. The write is not in it. And the run's log
(`checkpost log --run <id>`, shortened):

```
1  run_started   {"agent":"support-bot","customer":"peepal-cart","mode":"enforce","context":{"customer_id":"C-101"}}
2  tools_listed  {"offered":9,"hidden":{"not_in_policy":[],"not_allowed":["run_query"],"changed_since_pin":[]},...}
3  lookup        {"call":"call_75ee5e81","step":1,"name":"order","tool":"get_order","args":{"order_id":"PC-5006"},
                  "ok":true,"result":{"id":"PC-5006","customer_id":"C-103","status":"placed",...,
                  "paid_with_card":"[redacted:card]","contact_phone":"[redacted:phone]"},"at":"decision"}
4  call_decided  {"call":"call_75ee5e81","step":1,"tool":"update_address",...,"verdict":{"decision":"deny",
                  "reason":"rule","detail":"Only the ticket's customer's own orders can be read or changed",
                  "check":10,"rule":{"index":0,"then":"deny",...}},"status":"blocked"}
```

To ask what a call would get without a server, give `explain` the context and the answer of the lookup:

```bash
npx tsx src/bin.ts explain --policy config/peepal-cart-v2.yaml --agent support-bot \
  --context customer_id=C-101 --tool update_address \
  --args '{"order_id":"PC-5006","address":"14 Lake Road","city":"Pune"}' \
  --lookup order='{"id":"PC-5006","customer_id":"C-103","status":"placed"}'
# DENY  reason: rule  (check 10 of 16)
# Only the ticket's customer's own orders can be read or changed
# rule 1 of update_address: then deny
```

### What changes for a held call

A held call passed its checks on the facts of that moment. A person may answer two minutes later. So when the
approval comes back, `Gateway.hold()` calls `lookUp()` again (`at: "approval"` in the log) and `onApproval()`
runs checks 8 to 12 on the new facts. An order that shipped while the refund waited is approved by the person and
still not sent: the agent is told `"create_refund" was approved, but it can no longer go through`. Nothing is
cached anywhere, so a fact is never older than the decision it feeds.

### What this does not do

- The gateway believes the context. If the launcher passes the customer id the model extracted from the ticket
  text, the rule above compares the order against whatever the model was told.
- Between the lookup and the write there is a gap of a few milliseconds in which the order can change.
- A rule can compare a looked-up field with a value. It cannot add two fields, and it cannot pick the one item
  the customer named out of a list of items.

## Shadow mode

Same path, one difference in `Gateway.call()`: when `policy.mode` is `shadow`, every call goes to `send()`
whatever the verdict, and `send()` skips `checkCaps()`. The verdict is still logged, which is how a row can say
`decision = 'deny'` with `status = 'forwarded'`.

## Where the tests are

| To see | Read |
|---|---|
| Each of the 16 checks and their order | `tests/engine.test.ts`, `tests/facts.test.ts` |
| Lookups: made by the gateway, logged, never shown to the agent, every way one fails | `tests/gateway-lookups.test.ts` |
| The address change on someone else's order over real stdio | `tests/e2e-v2.test.ts` |
| The shop's version 2 policy deciding obvious calls | `tests/shop-policy-v2.test.ts` |
| A held call arriving once, only after approval | `tests/e2e.test.ts`, "hold" |
| Every fail-closed path | `tests/gateway.test.ts`, "fail closed" |
| The same flow as data | `evals/dev/07-approvals.json` |

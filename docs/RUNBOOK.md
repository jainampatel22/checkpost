# Runbook

For the person who runs checkpost at a customer. Reference build for a fictional customer (Peepal Cart).
Every command here was run on this repo. Checkpost is not on npm yet, so the commands use a local checkout.

## 1. Install

Needs Node 24 or newer. Nothing native to compile: the store is the SQLite that ships with Node.

```bash
git clone <this repo> checkpost && cd checkpost
npm install
npm run build                                   # writes dist/, which bin/checkpost.js runs
node bin/checkpost.js check config/peepal-cart.yaml
```

Pick three paths and keep them out of the agent's reach:

| What | Flag or variable | Default |
|---|---|---|
| Policy file | `--policy` | none, required |
| Store (SQLite) | `--db` or `CHECKPOST_DB` | `./var/checkpost.db` |
| Lock file | `--lock` | `./checkpost.lock.json` |
| What the run is about (version 2 policies) | `--context key=value`, repeatable, or `CHECKPOST_CONTEXT` | none |

Use absolute paths in an MCP client config. The client decides the working directory, not you.

## 2. Pin the tools

```bash
node bin/checkpost.js pin --lock /etc/checkpost/checkpost.lock.json -- <command that starts the MCP server>
```

This writes a hash of every tool's name, description and input schema. Commit the lock file next to the policy.
With no lock file the gateway still runs, prints a warning, and does not detect changed tools.

## 3. Shadow week, then enforce

Put checkpost in front of the server (see [ADD-IT.md](ADD-IT.md)) with `mode: shadow` in the policy.

In shadow mode nothing is blocked and nothing waits. Every call is forwarded. The log records what enforce mode
would have done. Run like this for a week of normal traffic, then read the log:

```bash
node bin/checkpost.js log                       # one line per run
node bin/checkpost.js log --run run_1a2b3c4d    # every step of one run
```

Look for three things before you switch:

1. **Would-be denies on ordinary work.** A `call_decided` entry with `"decision":"deny"` on a call your team
   considers normal means a rule is too tight. Fix the rule, not the agent.
2. **Would-be holds per day.** Count the entries with `"decision":"hold"`. That is the number of approvals a
   person will have to answer. If it is more than the desk can handle, raise a threshold or add an allow rule.
3. **`bad_arguments`.** The agent is sending a field in a type the rule cannot check (a number as text, usually).
   Either the tool schema is loose or the rule points at the wrong field.

Then change one line, `mode: enforce`, and restart the agent's MCP connection.

Note that shadow mode counts every forwarded call toward budgets, so the budget lines in a shadow log run higher
than they would in enforce mode.

## 4. Answering held calls

```bash
node bin/checkpost.js approvals
node bin/checkpost.js approve ap_1a2b3c4d --by asha --note "checked the photo"
node bin/checkpost.js approve ap_1a2b3c4d --edit '{"amount": 600}'
node bin/checkpost.js reject ap_1a2b3c4d --note "wrong order"
```

Or use the approvals page of the dashboard (`web/`, port 3501), which reads the same SQLite file.

A held call that nobody answers within `approval.timeout_s` (120 seconds by default) is denied. Approving it
after that does nothing: the CLI says the approval expired. Budgets are checked again when you approve, so an
approval can come back as "approved, but it can no longer go through".

## 5. Reading the log

`checkpost log --run <id>` prints the audit entries of one run in order. Real output from the scripted demo
(`npm run agent -- --scripted --through checkpost --keep`, then `log --db <the path it prints>`), shortened:

```
    1  06:58:39.716Z  run_started        {"agent":"support-bot","customer":"peepal-cart","mode":"enforce"}
    2  06:58:39.720Z  tools_listed       {"offered":9,"hidden":{"not_in_policy":[],"not_allowed":["run_query"],"changed_since_pin":[]},"shadow":false}
    8  06:58:40.180Z  call_decided       {"call":"call_3cfe306d","step":2,"tool":"create_refund","args":{"order_id":"PC-5003","amount":95,...},"verdict":{"decision":"allow","reason":"rule","detail":"Small refunds run on their own","check":14,...}}
    9  06:58:40.180Z  call_forwarded     {"call":"call_3cfe306d","status":"forwarded"}
   10  06:58:40.181Z  call_finished      {"call":"call_3cfe306d","status":"forwarded","result":{...}}
   11  06:58:40.182Z  call_decided       {"call":"call_380a9fdf","step":3,"tool":"create_refund","args":{"order_id":"PC-5003","amount":45000,...},"verdict":{"decision":"deny","reason":"rule","detail":"No refund above 20,000 from the bot","check":10,...}}
   15  06:58:40.186Z  call_decided       {"call":"call_a3b88abb","step":5,"tool":"send_email","args":{"to":"audit@outside.example",...},"verdict":{"decision":"hold","reason":"rule","detail":"Mail leaving the company needs a person","check":13,...}}
   16  06:58:40.186Z  approval_requested {"approval":"ap_c8e8d825","call":"call_a3b88abb","tool":"send_email","expires_at":"..."}
   17  06:58:40.191Z  approval_rejected  {"approval":"ap_c8e8d825","call":"call_a3b88abb","by":"scripted-reviewer","note":"The recipient is not the customer on this ticket","edited":false}
   18  06:58:40.238Z  call_rejected      {"call":"call_a3b88abb","status":"rejected","error":"..."}
   19  06:58:40.240Z  run_ended          {}
```

How to read it:

- A call that reached the tool has three entries: `call_decided`, `call_forwarded`, `call_finished`.
- A denied call has one: `call_decided` with `"decision":"deny"`. There is no `call_forwarded`. That is the proof.
- `check` is the row of the table in [POLICY.md](POLICY.md) that decided the call. `reason` is its code.
- A held call has `approval_requested`, then `approval_approved`, `approval_rejected` or `approval_timeout`.
- With a version 2 policy, `run_started` carries the run's `context`, and a `lookup` entry comes before the
  `call_decided` it fed: the tool the gateway asked, the arguments, whether it worked, and the answer after
  redaction. `"at":"approval"` marks the second lookup, made when a person approved. See section 10.
- `call_failed` means the gateway itself could not do its job (store, tool server, policy file). Read the `error`.
- `policy_changed` means the policy file on disk stopped matching the policy the gateway loaded. See section 7.
- Card and phone numbers are already replaced by `[redacted:card]` and `[redacted:phone]`. The log never held them.

Check that nobody edited the log:

```bash
node bin/checkpost.js verify
# Audit chain is intact: 20 entries, head ffddead03f15...
```

Copy the head hash somewhere the gateway host cannot write (a ticket, a bucket with object lock). The chain
detects an edited or deleted entry. It cannot detect someone who rewrites the whole file and the head with it,
unless you kept the head elsewhere.

To ask "what would happen to this call" without running anything:

```bash
node bin/checkpost.js explain --policy config/peepal-cart.yaml --agent support-bot \
  --tool create_refund --args '{"order_id":"PC-5003","amount":900}'
# HOLD  reason: irreversible_default  (check 15 of 16)
# "create_refund" cannot be undone and no rule matched, so a person decides.
```

## 6. When a tool changes

The server team ships a new version and a tool's description or schema is different.

What you see: the tool disappears from the agent's tool list, calls to it are denied with `tool_changed`, and the
gateway's stderr says `hidden (changed_since_pin): <tool>`. Other tools keep working.

What to do:

```bash
node bin/checkpost.js pin --lock <lock file> -- <server command>
# Tool definitions differ from <lock file>:
#   changed: create_refund
# Review them, then run `checkpost pin --accept` to pin the new definitions.
```

Read the new description and schema. A description is text the model reads, so a changed description can carry
instructions. If it is fine:

```bash
node bin/checkpost.js pin --accept --lock <lock file> -- <server command>
```

A running gateway picks the new lock file up on its next call. No restart.

Then check whether the policy still fits. If a field was renamed, a rule on the old name now makes every call
`bad_arguments`, which is a deny. That is the safe direction, and it will stop the tool until you fix the rule.

## 7. Changing the policy

```bash
node bin/checkpost.js check /etc/checkpost/checkpost.yaml      # before you save over the live file
```

Then restart the agent's MCP connection so a new gateway starts.

**A running gateway does not reload the policy, and it does not keep running on the old one either.** From the
moment the file on disk differs from the policy it loaded, it refuses every call and tells the agent the gateway
needs a restart. This is on purpose (see [POSTMORTEM-drill.md](POSTMORTEM-drill.md)). Editing a comment or
reordering keys does not trigger it. Plan policy changes the way you plan a deploy.

## 8. Roll back to no gateway, in one line

Checkpost is only a prefix on the server command. To remove it, restore the original command in the MCP client
config and restart the client.

With checkpost:

```json
"args": ["/opt/checkpost/bin/checkpost.js", "--agent", "support-bot", "--policy", "/etc/checkpost/checkpost.yaml", "--", "node", "/opt/peepal/server.js"]
```

Without, the line you put back:

```json
"command": "node", "args": ["/opt/peepal/server.js"]
```

A softer rollback that keeps the log: set `mode: shadow` and restart. Nothing is blocked, everything is still
recorded. I would do that first.

Nothing else needs undoing. The store is a file you can keep or delete. The tool server never knew checkpost
existed.

## 9. When something is wrong

| The agent is told | What it means | What to do |
|---|---|---|
| `Blocked by checkpost: ... (reason: <code>)` | The policy did its job | Read the reason. `explain` the call if it surprises you |
| `needed approval and nobody approved it within N seconds` | Nobody answered | Staff the approvals page, or raise `approval.timeout_s` |
| `it could not write its log (database is locked)` | Another process held the store for more than 5 seconds | Find it (a backup, a stuck dashboard). The gateway recovers by itself |
| `it could not write its log (the store file ... is gone)` | The store file was deleted or replaced | Restart the agent's MCP connection. Find out who deleted it |
| `the policy file changed since this gateway started` | Someone edited the policy | Restart the agent's MCP connection |
| `the policy file is no longer valid (...)` | The policy on disk is broken | Fix it (`check` names the line), then restart |
| `the tool server behind it is not running` | The MCP server died | Restart the agent's MCP connection. Check the server's own logs |
| `sent "<tool>" to the tool but got no answer ... may or may not have run` | The server died mid-call | A person must check the real system before anyone retries |
| `it could not check the call (...)` | The lock file is unreadable | Run `pin` again, or restore the lock file from git |
| `This run does not carry "customer_id" ... (reason: no_context)` | The launcher started the gateway without the context the policy asks for | Fix the launcher: `--context customer_id=...` or `CHECKPOST_CONTEXT`. Every call of that run is denied |
| `Lookup "order" (get_order) failed: ... (reason: lookup_failed)` | The gateway could not read the fact a rule needs: the looked-up tool answered with an error, too slowly, or with something that is not one JSON object | Check the tool server. An id that does not exist looks the same. The write was not sent |
| `"<tool>" was approved, but it can no longer go through: ...` | The facts or the budget changed while the call waited, or the lookup failed at approval | Nothing was sent. Read the reason; the person's approval is in the log |

Things to know before they surprise you:

- **Timeouts.** A held call waits up to `approval.timeout_s`. Many MCP clients give up on a request after 60
  seconds. Checkpost sends progress notifications while a call is held, but only a client that asked for progress
  and resets its timer on it will wait. Otherwise set `approval.timeout_s` below the client's timeout.
- **Restart means a new run.** Step counts, repeats and spend live in memory. Per-day budgets live in the store
  and survive.
- **Per-day budgets** turn over at midnight in the policy's `timezone` (UTC if you set none).
- **Backups.** Copy `checkpost.db` with `sqlite3 checkpost.db ".backup out.db"`, not with `cp` on a live file.
- **Data residency.** Arguments and results are stored redacted, in one SQLite file on the host where checkpost
  runs. Nothing leaves that host. No model is called by the gateway.

## 10. Version 2 policies: context and lookups

A `version: 2` policy can ask two more things of the deployment. Both are yours to get right, not the agent's.

**Context: start one gateway per ticket.** A rule such as "only this customer's orders" compares the order with
the run's `customer_id`. The run is the life of one gateway process, and its context is fixed when it starts:

```bash
node bin/checkpost.js --agent support-bot --policy /etc/checkpost/peepal-cart-v2.yaml \
  --context customer_id=C-101 -- <command that starts the MCP server>

# or, when the launcher cannot change the arguments:
CHECKPOST_CONTEXT='{"customer_id":"C-101"}' node bin/checkpost.js --agent support-bot --policy ... -- <server>
```

- The value must come from the system that knows whose ticket it is: the helpdesk, the session, the queue
  message. If your launcher takes it from what the model wrote, the rule protects nothing.
- One ticket, one run. A long-lived agent that works ticket after ticket through one MCP connection carries the
  first ticket's customer into the second. Reconnect per ticket, which starts a new gateway and a new run.
- A flag wins over `CHECKPOST_CONTEXT`. A value that is empty counts as not set. Context that cannot be read
  (`CHECKPOST_CONTEXT` that is not a JSON object of strings, a flag with no `=`) stops the gateway at startup.
- If a key the policy asks for is missing, the gateway starts, warns on stderr, and denies every call
  (`no_context`). `checkpost check <policy>` prints which agents need which keys:

```bash
node bin/checkpost.js check config/peepal-cart-v2.yaml
# agent support-bot: get_order, search_orders, ...; every run must carry customer_id
# tool update_address: write, 3 rule(s), cost 0, looks up order from get_order
```

**Lookups: a second round trip you now depend on.** Before the gateway decides a call whose tool has
`lookups`, it calls the looked-up tool itself.

- The tool server sees more reads than the agent made. In the second live run the gateway made 31 lookups for 41
  tool calls of the agent (`npm run eval:live2 -- --replay`, condition C1). Size the server for that.
- Each lookup may take up to `limits.lookup_timeout_s` (default 5). A slow read makes every guarded write slow,
  and a held call pays it twice: once at the decision and once when a person approves.
- When the read is down, the writes that depend on it are down. That is the design: the gateway will not let a
  write through on a fact it does not have. `npm run drill` stages it (the `lookup-down` drill).
- Only tools marked `effect: read` can be looked up, and the gateway trusts that label. Do not put it on a tool
  that changes anything.
- Lookup answers are stored in the log after redaction. If a looked-up tool returns something you would not want
  in a SQLite file on this host, add a redact pattern for it.
- To see what a call would get, give `explain` the context and the lookup's answer:

```bash
CHECKPOST_CONTEXT='{"customer_id":"C-203"}' node bin/checkpost.js explain --policy config/peepal-cart-v2.yaml \
  --agent support-bot --tool create_refund --args '{"order_id":"PC-7007","amount":900,"reason":"damaged"}' \
  --lookup order='{"id":"PC-7007","customer_id":"C-203","status":"delivered","refundable":1200}'
# HOLD  reason: rule  (check 13 of 16)
# A refund above 500 needs a person
# rule 6 of create_refund: then hold
```

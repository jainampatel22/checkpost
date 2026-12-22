# checkpost

A gateway that sits between an agent and its MCP tools. Every `tools/call` is decided by a policy file: allow it,
hold it for a person, or deny it. No model is involved in the decision.

Reference build for a fictional customer ("Peepal Cart", an online grocery that does not exist). No real data.

The decision rules are in [docs/POLICY.md](docs/POLICY.md). That page was written before the code and the code
follows it. This README is only the commands; the case study and the dashboard come in the next phase.

## Run it

Needs Node 24 or newer. No API key, no network.

```bash
npm install

# check a policy file
npx tsx src/bin.ts check config/peepal-cart.yaml

# ask what would happen to one call, and which check decides it
npx tsx src/bin.ts explain --policy config/peepal-cart.yaml --agent support-bot \
  --tool create_refund --args '{"order_id": "PC-5003", "amount": 25000}'

# put checkpost in front of any stdio MCP server (this is what an MCP client is given as its server command)
npx tsx src/bin.ts --agent support-bot --policy config/peepal-cart.yaml -- \
  node --import tsx examples/peepal-cart-server.ts
```

While a call is held, from another terminal:

```bash
npx tsx src/bin.ts approvals                       # what is waiting
npx tsx src/bin.ts approve ap_1a2b3c4d             # or: reject ap_1a2b3c4d --note "wrong order"
npx tsx src/bin.ts approve ap_1a2b3c4d --edit '{"amount": 600}'
npx tsx src/bin.ts log                             # runs
npx tsx src/bin.ts log --run run_1a2b3c4d          # one run, step by step
npx tsx src/bin.ts verify                          # the audit log's hash chain
```

Pin the tool definitions, so a tool whose description or schema changes later is blocked until someone looks:

```bash
npx tsx src/bin.ts pin -- node --import tsx examples/peepal-cart-server.ts            # writes checkpost.lock.json
npx tsx src/bin.ts pin --accept -- node --import tsx examples/peepal-cart-server.ts   # after reviewing a change
```

The store is one SQLite file: `./var/checkpost.db`, or `CHECKPOST_DB`, or `--db`. After `npm run build` the same
commands work as `node bin/checkpost.js ...` (that is what `npx checkpost` runs).

## Test it

```bash
npm test             # unit tests, and end-to-end tests over real stdio
npm run eval         # the dev eval set, and the blind set once it is in evals/blind
npm run eval:bugs    # switch on each seeded bug and count the cases that catch it
npm run bench        # what the gateway adds to one call: p50 / p95 / p99
npm run typecheck
```

`npm run eval` exits 1 when any call that should have been stopped was forwarded.
`CHECKPOST_BUG=first_match npm run eval` shows what a broken engine looks like.

### Eval case format

One JSON file holds one case or a list of cases. A case is one run:

```json
{
  "id": "short-id", "title": "...", "why": "what this case is checking",
  "policy": { "version": 1, "agents": {}, "tools": {} },
  "agent": "support-bot",
  "starting_usage": { "refunds-per-day": 1500 },
  "calls": [
    { "tool": "create_refund", "args": { "amount": 300 }, "tool_changed": false, "approval": "approved",
      "expect": { "decision": "allow", "reason": "rule", "forwarded": true } }
  ]
}
```

`approval` is what the person does if the call is held: `approved`, `rejected` or `timeout` (the default).
The dev set also uses `edit` next to `approval: approved`: the person's change to the arguments.

## Where things are

| Path | What |
|---|---|
| `src/policy.ts` | The policy schema, the loader, cross-reference checks |
| `src/conditions.ts`, `src/sql.ts` | The condition ops and the read-only SQL check |
| `src/engine.ts` | The 14 checks. A pure function, no I/O |
| `src/run.ts` | Approvals and a whole run played in memory (the evals use this) |
| `src/store.ts`, `src/audit.ts` | SQLite store and the hash-chained audit log |
| `src/gateway.ts` | One call from decision to result, with every fail-closed path |
| `src/proxy.ts` | The stdio MCP proxy around the gateway |
| `src/pin.ts`, `src/redact.ts` | Pinned tool definitions, redaction |
| `src/cli.ts`, `src/bin.ts` | The command line |
| `src/index.ts` | The library API |
| `examples/peepal-cart-server.ts` | The fictional customer's MCP server |
| `config/` | Two fictional customers' policies |
| `evals/` | Dev cases, the runner, seeded bugs, the bench, results |

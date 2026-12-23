# Deploying checkpost at a customer

Reference build for a fictional customer. I verified everything here by running it natively. There is no Docker
daemon on my machine, so the Dockerfile and the compose file are written but **not built**. The gateway stage of
the Dockerfile is the same three commands I ran from a clean clone: `npm ci`, `npm run build`, `npm prune`.

What I ran, from a clean clone of this repo:

```bash
npm ci --ignore-scripts && npm run build && npm prune --omit=dev --ignore-scripts
node bin/checkpost.js explain --policy config/peepal-cart.yaml --agent support-bot \
  --tool create_refund --args '{"order_id":"PC-5003","amount":45000}'
# DENY  reason: rule  (check 10 of 16)
# No refund above 20,000 from the bot
# rule 2 of create_refund: then deny
```

That is the gateway image without the container around it: the built `dist/`, `bin/`, `config/` and the
production dependencies only. The dashboard stage of the Dockerfile I did not run at all.

## What runs where

Checkpost is not a server you deploy and point agents at. It is a prefix on the command that starts an MCP
server, so it runs **wherever the agent's MCP client runs**, as a child process of it.

| Piece | Where it runs | What it needs |
|---|---|---|
| The gateway (`bin/checkpost.js`) | Same host or container as the agent | Read access to the policy and lock file, write access to the store |
| The tool server | Child of the gateway | Whatever it needed before. It does not know checkpost exists |
| The store (`checkpost.db`) | A local disk or local volume | Shared by the gateway, the CLI and the dashboard. One host |
| The dashboard (`web/`, port 3501) | Anywhere that can open the store file | Bind it to localhost or put it behind the customer's SSO |

## Three ways to put the gateway next to the agent

1. **On the agent's host.** Clone, `npm install`, `npm run build`, and change the MCP config
   (`deploy/mcp.example.json`, explained in `docs/ADD-IT.md`).
2. **In the agent's container.** Build the gateway image and copy it in:

   ```dockerfile
   FROM your-agent-image
   COPY --from=checkpost /opt/checkpost /opt/checkpost
   ```

   Mount the store volume at `/data` and the policy and lock file read-only at `/etc/checkpost`. The agent image
   needs Node 24 or newer.
3. **As a library**, when the agent and its tools are one Node process (`docs/ADD-IT.md`, last section).

## Environment

See `.env.example`. The gateway needs no secrets and makes no network calls. It does not call a model.

| Setting | Meaning |
|---|---|
| `--policy` | The policy file. Mount it read-only. The agent's user should not be able to write it |
| `--lock` | The pinned tool definitions. Same |
| `--db` or `CHECKPOST_DB` | The store. The only thing the gateway writes |
| `CHECKPOST_POLL_MS` | How often a held call checks for an answer (default 500) |
| `--context key=value` or `CHECKPOST_CONTEXT` | Version 2 policies only: what the run is about, for example the ticket's customer. Set by the launcher from the system that knows, once per ticket. `CHECKPOST_CONTEXT` is one JSON object of strings; a flag wins over it |

## Data residency

Everything checkpost keeps is in one SQLite file on the customer's host: runs, calls, arguments, results,
approvals, budget usage, the audit log. Arguments and results are redacted with the policy's patterns before
they are written, and results are redacted before they go back to the agent. Nothing is sent anywhere. There is
no telemetry.

Two limits. Redaction is pattern-based, so it only removes what the patterns describe. And the file is not
encrypted: use an encrypted volume if the customer requires encryption at rest.

## Backups and the audit head

```bash
sqlite3 /data/checkpost.db ".backup /backup/checkpost-$(date +%F).db"
checkpost verify            # prints the head hash of the audit chain
```

Store the head hash somewhere the gateway host cannot write. Without it, the chain proves that nobody edited a
row, but not that nobody replaced the whole file.

## Rollout

1. `mode: shadow` for a week. Nothing is blocked. Read the log (`docs/RUNBOOK.md`, section 3).
2. `mode: enforce`. Restart the agents' MCP connections.

## Rollback

- **Soft:** set `mode: shadow` and restart the agents' MCP connections. Nothing is blocked, the log continues.
- **Hard, one line:** put the original server command back in the MCP config and restart the client. The tool
  server never knew the gateway was there, so there is nothing else to undo. Keep the store file for the record.

## Upgrading checkpost

Replace `/opt/checkpost`, restart the agents' MCP connections. The store schema is created with
`CREATE TABLE IF NOT EXISTS`. There are no migrations yet, so a release that changes a table will need one.
That is a known gap, not a solved problem.

## With a version 2 policy

Two things change for the person deploying (details in `docs/RUNBOOK.md`, section 10):

- **One gateway run per ticket.** The context is fixed when the gateway starts, so the agent's launcher starts the
  MCP connection per ticket with `--context customer_id=<from the helpdesk>`. A static `mcp.example.json` with a
  customer id in it is only right for a single-user tool.
- **The gateway now reads from the tool server on its own.** Every guarded call costs one extra read, and when
  that read is down or slower than `limits.lookup_timeout_s`, the guarded writes are refused.

## What this deploy story does not cover

- More than one host. SQLite on a network share is not safe. Several hosts need a different store.
- Remote MCP servers over HTTP. Checkpost wraps stdio servers only.
- Authentication for the dashboard. It has none of its own.

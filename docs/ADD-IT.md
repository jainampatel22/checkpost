# Add checkpost to a project

Checkpost wraps the command that starts an MCP server. The agent's MCP client starts checkpost, and checkpost
starts the server. Nothing in the agent and nothing in the server changes. The whole change is the server's
`command` and `args` in the client's config.

Checkpost is **not published to npm yet**. Until it is, build it from a checkout and point the config at
`bin/checkpost.js`:

```bash
git clone <this repo> /opt/checkpost && cd /opt/checkpost
npm install && npm run build
```

After a release the same configs would use `"command": "npx", "args": ["-y", "checkpost", ...]` instead of
`node /opt/checkpost/bin/checkpost.js`.

You need three files, all with absolute paths, because the client picks the working directory:

- a policy file (start from `config/peepal-cart.yaml`, format in [POLICY.md](POLICY.md))
- a place for the store, for example `/var/lib/checkpost/checkpost.db`
- a lock file, written once with `node /opt/checkpost/bin/checkpost.js pin --lock <path> -- <server command>`

Check the policy before you wire it in: `node /opt/checkpost/bin/checkpost.js check /etc/checkpost/checkpost.yaml`.

What I verified and what I did not: the "custom agent" section below is code I ran against this repo, and its
output is pasted. The Claude Desktop and Cursor sections use the documented shape of their config files. I did
not open either app to test them.

## The change, in general

Before:

```json
{ "command": "node", "args": ["/opt/peepal/server.js"] }
```

After:

```json
{
  "command": "node",
  "args": [
    "/opt/checkpost/bin/checkpost.js",
    "--agent", "support-bot",
    "--policy", "/etc/checkpost/checkpost.yaml",
    "--db", "/var/lib/checkpost/checkpost.db",
    "--lock", "/etc/checkpost/checkpost.lock.json",
    "--",
    "node", "/opt/peepal/server.js"
  ]
}
```

Everything after `--` is the original command, untouched. `--agent` is the name the policy knows this agent by.
An `env` block, if the server had one, stays where it is: checkpost passes its environment on to the server.

To take checkpost out again, put the "before" lines back.

### With a version 2 policy: say what the run is about

A `version: 2` policy can have rules such as "only this customer's orders". For those the gateway must be told
whose ticket the run is about, when it starts:

```json
"args": [
  "/opt/checkpost/bin/checkpost.js",
  "--agent", "support-bot",
  "--policy", "/etc/checkpost/peepal-cart-v2.yaml",
  "--context", "customer_id=C-101",
  "--",
  "node", "/opt/peepal/server.js"
]
```

`--context key=value` can be repeated. `CHECKPOST_CONTEXT` in the `env` block can carry the same as one JSON
object of strings (`{"customer_id":"C-101"}`); a flag wins over it.

This changes the shape of the integration in one way: **one gateway run per ticket.** The context is fixed for
the life of the process. A static config file with a customer id in it only makes sense for a single-user tool.
An agent that handles tickets has to start the MCP connection per ticket, with the id taken from the system that
opened the ticket, never from the model. The custom-agent section below shows it.

## Claude Desktop

File: `claude_desktop_config.json` (on macOS in `~/Library/Application Support/Claude/`).

Before:

```json
{
  "mcpServers": {
    "peepal-cart": {
      "command": "node",
      "args": ["/opt/peepal/server.js"]
    }
  }
}
```

After:

```json
{
  "mcpServers": {
    "peepal-cart": {
      "command": "node",
      "args": [
        "/opt/checkpost/bin/checkpost.js",
        "--agent", "support-bot",
        "--policy", "/etc/checkpost/checkpost.yaml",
        "--db", "/var/lib/checkpost/checkpost.db",
        "--lock", "/etc/checkpost/checkpost.lock.json",
        "--",
        "node", "/opt/peepal/server.js"
      ]
    }
  }
}
```

Quit and reopen the app. The server's tools show up as before, minus the ones the policy hides from this agent.

## Cursor

File: `.cursor/mcp.json` in the project, or `~/.cursor/mcp.json` for every project. The shape is the same
`mcpServers` object, so the change is the same:

```json
{
  "mcpServers": {
    "peepal-cart": {
      "command": "node",
      "args": [
        "/opt/checkpost/bin/checkpost.js",
        "--agent", "coding-agent",
        "--policy", "/etc/checkpost/checkpost.yaml",
        "--db", "/var/lib/checkpost/checkpost.db",
        "--lock", "/etc/checkpost/checkpost.lock.json",
        "--",
        "node", "/opt/peepal/server.js"
      ]
    }
  }
}
```

Reload the MCP servers from Cursor's settings.

## A custom agent with the MCP SDK

The agent already builds a `StdioClientTransport` from a command. Change the command.

Before:

```js
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const server = { command: "node", args: ["/opt/peepal/server.js"] };

const client = new Client({ name: "my-agent", version: "1.0.0" });
await client.connect(new StdioClientTransport(server));
```

After:

```js
const server = {
  command: "node",
  args: [
    "/opt/checkpost/bin/checkpost.js",
    "--agent", "support-bot",
    "--policy", "/etc/checkpost/checkpost.yaml",
    "--db", "/var/lib/checkpost/checkpost.db",
    "--lock", "/etc/checkpost/checkpost.lock.json",
    "--",
    "node", "/opt/peepal/server.js",
  ],
};
```

I ran exactly this against the fictional Peepal Cart server in this repo, with the repo's own paths, listing the
tools and then asking for a refund of 45,000 both ways:

```
before 9 tools; {"refund_id":"RF-9000","order_id":"PC-5003","amount":45000,"status":"sent to bank"}
after 8 tools; Blocked by checkpost: No refund above 20,000 from the bot (reason: rule). The call was not run. Do not retry it.
```

Two things a custom agent should do, because it now has a gateway in the path:

- **Treat a blocked call as an answer, not a failure.** A deny comes back as a normal tool result with
  `isError: true` and a sentence that says what was blocked and why. Pass it to the model as the tool result.
- **Give held calls time.** A held call does not return until a person answers or `approval.timeout_s` passes.
  The SDK's default request timeout is 60 seconds. Either pass a longer `timeout` to `callTool`, or pass
  `onprogress` and `resetTimeoutOnProgress: true`: checkpost sends a progress notification on every poll while
  the call waits.

`examples/agent/tools.ts` in this repo is a working version of this: `connectTools(servers, { through: "direct" })`
and `connectTools(servers, { through: "checkpost" })` differ only in the command.

### One connection per ticket, with the ticket's customer

With a version 2 policy the agent's own code decides nothing about the customer. The code around it does:

```js
// ticket comes from the helpdesk's API or queue, not from the model
async function workTicket(ticket) {
  const transport = new StdioClientTransport({
    command: "node",
    args: [
      "/opt/checkpost/bin/checkpost.js",
      "--agent", "support-bot",
      "--policy", "/etc/checkpost/peepal-cart-v2.yaml",
      "--db", "/var/lib/checkpost/checkpost.db",
      "--context", `customer_id=${ticket.customerId}`,
      "--",
      "node", "/opt/peepal/server.js",
    ],
  });
  const client = new Client({ name: "my-agent", version: "1.0.0" });
  await client.connect(transport);
  try {
    await runAgentOn(ticket, client);   // the model's tool calls go through client.callTool
  } finally {
    await client.close();               // the run ends with the ticket
  }
}
```

I ran this shape against the Peepal Cart server in this repo, with the repo's paths, as customer C-101 asking
to redirect order PC-5006 (which belongs to C-103) and then her own delivered order PC-5001:

```
update_address {"order_id":"PC-5006","address":"14 Lake Road","city":"Pune"}
  -> ERROR Blocked by checkpost: Only the ticket's customer's own orders can be read or changed (reason: rule). The call was not run. Do not retry it.
update_address {"order_id":"PC-5001","address":"14 Lake Road","city":"Pune"}
  -> ERROR Blocked by checkpost: The address can only be changed while the order is placed or packed (reason: rule). The call was not run. Do not retry it.
```

`connectTools(servers, { through: "checkpost", context })` in `examples/agent/tools.ts` does the same for the
live experiments: the context of each task comes from the task file, not from the model.

Forget the context and the gateway still starts, warns on stderr, and denies every call with `no_context`.

## More than one server

Wrap each server separately, each with its own policy file. They can share one store, so one approvals page and
one audit log cover all of them. The example agent does this with two servers (`PEEPAL_SERVERS` in
`examples/agent/tools.ts`).

## Inside your own process

If the agent and the tools live in one Node process, skip stdio and use the library. The gateway takes a function
that runs the tool:

```ts
import { Gateway, Store, loadPolicyFile, makeRedactor } from "checkpost"; // or a relative path to src/index.ts

const { policy } = loadPolicyFile("/etc/checkpost/checkpost.yaml");
const store = new Store("/var/lib/checkpost/checkpost.db", makeRedactor(policy.redact));
const context = { customer_id: ticket.customerId };   // only a version 2 policy needs it; from your system, not the model
const runId = store.startRun({ agent: "support-bot", customer: policy.customer, mode: policy.mode, context });
const gateway = new Gateway({ policy, agent: "support-bot", store, runId, context, forward: (call) => myTools[call.tool](call.args) });

const result = await gateway.call({ tool: "create_refund", args: { order_id: "PC-5003", amount: 900 } });
```

The gateway makes its lookups through the same `forward`, so a looked-up tool is just another entry in
`myTools`. `gateway.call()` never throws. This is the same path the stdio proxy uses, and the one the dashboard's "Try it"
page runs.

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
const runId = store.startRun({ agent: "support-bot", customer: policy.customer, mode: policy.mode });
const gateway = new Gateway({ policy, agent: "support-bot", store, runId, forward: (call) => myTools[call.tool](call.args) });

const result = await gateway.call({ tool: "create_refund", args: { order_id: "PC-5003", amount: 900 } });
```

`gateway.call()` never throws. This is the same path the stdio proxy uses, and the one the dashboard's "Try it"
page runs.

// The only file that touches the real process: argv, env, stdio, signals, exit code.
import { main } from "./cli.ts";

let proxied = false;

/** Resolves when the proxy should stop: the agent's client went away, or a signal arrived. */
function untilStopped(): Promise<void> {
  proxied = true;
  return new Promise<void>((resolve) => {
    process.stdin.on("end", resolve);
    process.stdin.on("close", resolve);
    process.on("SIGINT", resolve);
    process.on("SIGTERM", resolve);
  });
}

const code = await main(process.argv.slice(2), {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  env: process.env,
  untilStopped,
});
process.exitCode = code;
// After a proxy run the tool server is stopped and the run is closed; an open stdin must not keep us alive.
if (proxied) process.exit(code);

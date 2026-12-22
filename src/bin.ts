// The only file that touches the real process: argv, env, stdio, signals, exit code.
import { main } from "./cli.ts";

/** Resolves when the proxy should stop: the agent's client went away, or a signal arrived. */
function untilStopped(): Promise<void> {
  return new Promise<void>((resolve) => {
    if (process.stdin.readableEnded || process.stdin.destroyed) return resolve();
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
// Always leave, whatever is still open: a gateway that did not start must not sit there holding a child process.
process.exitCode = code;
process.stdout.write("", () => process.exit(code));

// A guard for every test file that starts child processes, directly or through code under test (the CLI's `pin`,
// the example agent's tool connections). Importing this file is enough. Each child the test process starts gets
// a hard deadline after which it is killed, and whatever is still alive when the file's tests are over is killed
// then. A hung test can therefore not leave a gateway or a tool server running.
import { ChildProcess } from "node:child_process";
import { afterAll } from "vitest";

/** No child started by a test may outlive this. Longer than any single test is allowed to take. */
export const CHILD_DEADLINE_MS = 60_000;

const alive = new Set<ChildProcess>();

function kill(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  try {
    process.kill(child.pid, "SIGKILL");
  } catch {} // already gone
}

function watch(child: ChildProcess): void {
  if (!child.pid) return; // it never started
  alive.add(child);
  const deadline = setTimeout(() => kill(child), CHILD_DEADLINE_MS);
  deadline.unref(); // the deadline itself must not keep the test process alive
  child.once("exit", () => {
    clearTimeout(deadline);
    alive.delete(child);
  });
}

// Every way of starting a child asynchronously (spawn, fork, execFile, and libraries built on them) ends in this
// one method, so this is the single place to see them all.
type Spawn = (this: ChildProcess, ...args: unknown[]) => unknown;
const proto = ChildProcess.prototype as unknown as { spawn: Spawn; guarded?: boolean };
if (!proto.guarded) {
  const spawn = proto.spawn;
  proto.spawn = function (...args) {
    const out = spawn.apply(this, args);
    watch(this);
    return out;
  };
  proto.guarded = true;
}

/** The children this test process started that are still running. */
export function childrenAlive(): number[] {
  return [...alive].filter((c) => c.exitCode === null && c.signalCode === null).map((c) => c.pid!);
}

afterAll(() => {
  for (const child of alive) kill(child);
});

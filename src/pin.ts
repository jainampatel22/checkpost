// Pinning: remember what each upstream tool looked like when a person last reviewed it. A tool whose name,
// description or input schema changed since then is blocked until someone accepts the new definition.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { canonical } from "./engine.ts";

export interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface LockFile {
  version: 1;
  /** tool name -> sha256 of its name, description and input schema */
  tools: Record<string, string>;
}

export function toolHash(tool: ToolDefinition): string {
  const pinned = { name: tool.name, description: tool.description ?? "", inputSchema: tool.inputSchema ?? {} };
  return createHash("sha256").update(canonical(pinned)).digest("hex");
}

export function makeLock(tools: ToolDefinition[]): LockFile {
  const sorted = [...tools].sort((a, b) => (a.name < b.name ? -1 : 1));
  return { version: 1, tools: Object.fromEntries(sorted.map((t) => [t.name, toolHash(t)])) };
}

/** null when there is no lock file (pinning is off). A lock file that cannot be read throws: nothing should start. */
export function readLock(path: string): LockFile | null {
  if (!existsSync(path)) return null;
  const lock = JSON.parse(readFileSync(path, "utf8")) as LockFile;
  if (lock?.version !== 1 || typeof lock.tools !== "object" || lock.tools === null) throw new Error(`${path} is not a checkpost lock file`);
  return lock;
}

/** A reader that goes back to the file only when it changed on disk, so `pin --accept` reaches a running gateway. */
export function lockReader(path: string): () => LockFile | null {
  let seen: string | null = null;
  let lock: LockFile | null = null;
  return () => {
    const stat = existsSync(path) ? statSync(path) : null;
    const stamp = stat ? `${stat.mtimeMs}:${stat.size}` : "";
    if (stamp !== seen) {
      lock = readLock(path);
      seen = stamp;
    }
    return lock;
  };
}

export function writeLock(path: string, lock: LockFile): void {
  writeFileSync(path, `${JSON.stringify(lock, null, 2)}\n`);
}

/** Compare what upstream offers now with the lock. A tool the lock has never seen counts as changed. */
export function compareWithLock(lock: LockFile, tools: ToolDefinition[]): { changed: string[]; added: string[]; removed: string[] } {
  const now = new Set(tools.map((t) => t.name));
  return {
    changed: tools.filter((t) => Object.hasOwn(lock.tools, t.name) && lock.tools[t.name] !== toolHash(t)).map((t) => t.name),
    added: tools.filter((t) => !Object.hasOwn(lock.tools, t.name)).map((t) => t.name),
    removed: Object.keys(lock.tools).filter((name) => !now.has(name)),
  };
}

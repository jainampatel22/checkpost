// The policy watcher: a running gateway notices when the file on disk is no longer the policy it loaded.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPolicyFile, policyWatcher } from "../src/index.ts";
import { PEEPAL_POLICY } from "./helpers.ts";

let dir: string;
let path: string;
let tick = 0;
const original = readFileSync(PEEPAL_POLICY, "utf8");
/** Write the file and move its mtime on, so two writes in the same millisecond still count as a change. */
function write(text: string) {
  writeFileSync(path, text);
  const when = new Date(Date.now() + ++tick * 1000);
  utimesSync(path, when, when);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "checkpost-watch-"));
  path = join(dir, "policy.yaml");
  write(original);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("policyWatcher", () => {
  test("no problem while the file is the policy that was loaded", () => {
    const problem = policyWatcher(path, loadPolicyFile(path).policy);
    expect(problem()).toBeNull();
    expect(problem()).toBeNull();
  });

  test("comments, spacing and the order of keys are not a change", () => {
    const problem = policyWatcher(path, loadPolicyFile(path).policy);
    write(`# reviewed on Monday\n\n${original}`);
    expect(problem()).toBeNull();
    write(original.replace("version: 1\ncustomer: peepal-cart\n", "customer: peepal-cart\nversion: 1\n"));
    expect(loadPolicyFile(path).policy.customer).toBe("peepal-cart");
    expect(problem()).toBeNull();
  });

  test("any change to the rules is a problem until the file is the loaded policy again", () => {
    const problem = policyWatcher(path, loadPolicyFile(path).policy);
    write(original.replace("max: 5000", "max: 50000"));
    expect(problem()).toMatch(/changed since this gateway started, and it has to be restarted/);
    write(original.replace("mode: enforce", "mode: shadow"));
    expect(problem()).toMatch(/changed since this gateway started/);
    write(original);
    expect(problem()).toBeNull();
  });

  test("a file that is no longer a valid policy is a problem, and says where", () => {
    const problem = policyWatcher(path, loadPolicyFile(path).policy);
    write(original.replace("effect: irreversible   # no rules", "effect: dangerous   # no rules"));
    expect(problem()).toMatch(/no longer valid \(tools\.cancel_order\.effect: /);
    write("agents: [not yaml");
    expect(problem()).toMatch(/no longer valid \(\(file\): not valid YAML/);
  });

  test("a deleted file is a problem", () => {
    const problem = policyWatcher(path, loadPolicyFile(path).policy);
    rmSync(path);
    expect(problem()).toMatch(/no longer valid \(\(file\): cannot read/);
  });
});

// A running gateway holds the policy it loaded at startup. If the file on disk stops being that policy, the
// gateway must not carry on as if nothing happened: an operator who tightened a rule, or broke the file, believes
// the new file is in force. There is no hot reload on purpose. A run's budgets and counts were built under the
// old rules, and a restart puts the change in the log as a new run.
import { existsSync, statSync } from "node:fs";
import { canonical } from "./engine.ts";
import { PolicyError, loadPolicyFile, type Policy } from "./policy.ts";

/**
 * Returns a function that answers null while the file still holds the policy this gateway runs, and a reason when
 * it does not. The file is read again only when it changed on disk. Comments, spacing and key order do not count
 * as a change; any difference in the parsed policy does.
 */
export function policyWatcher(path: string, loaded: Policy): () => string | null {
  const running = canonical(loaded);
  let seen: string | null = null;
  let problem: string | null = null;
  return () => {
    const stat = existsSync(path) ? statSync(path) : null;
    const stamp = stat ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : "";
    if (stamp !== seen) {
      seen = stamp;
      problem = compare(path, running);
    }
    return problem;
  };
}

function compare(path: string, running: string): string | null {
  try {
    if (canonical(loadPolicyFile(path).policy) === running) return null;
    return "the policy file changed since this gateway started, and it has to be restarted to apply the new policy";
  } catch (e) {
    const first = e instanceof PolicyError ? e.errors[0] : undefined;
    return `the policy file is no longer valid (${first ? `${first.path}: ${first.message.split("\n")[0]!.replace(/:$/, "")}` : (e as Error).message}), and this gateway will not keep running on the copy it read at startup`;
  }
}

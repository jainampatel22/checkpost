// Every model response of the live experiment is kept in evals/live/cache, one file per turn, so the experiment
// can be scored again offline with no key (`--replay`) and a stopped run can pick up where it left off.
// The ledger counts every HTTP request sent to the model, retries included, and refuses the one after the cap.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonical } from "../../src/index.ts";
import { EmptyAnswerError, requestBody, type Model, type ModelReply } from "../../examples/agent/model.ts";

export const CAP = 160;
export class CapError extends Error {
  override name = "CapError";
}

export interface Ledger {
  cap: number;
  provider: string;
  model: string;
  /** HTTP requests sent to the model so far, whatever came back */
  requests: number;
  /** `at` is when the answer came back. `sent` is when the request left (recorded from the second experiment on). Status 0: no answer at all. */
  log: { n: number; at: string; sent?: string; run: string; turn: number; status: number }[];
}

export function loadLedger(dir: string): Ledger | null {
  const file = join(dir, "ledger.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Ledger) : null;
}

export function saveLedger(dir: string, ledger: Ledger): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "ledger.json"), `${JSON.stringify(ledger, null, 1)}\n`);
}

interface Entry {
  run: string;
  turn: number;
  model: string;
  /** sha256 of the exact request (model, messages, tools): a replay must ask the same thing to get this answer */
  request_sha256: string;
  reply: ModelReply;
}

export interface CachedModelOptions {
  dir: string;
  /** "<task>.<arm>" */
  run: string;
  provider: { name: "openrouter" | "gemini" | "openai"; model: string };
  /** the real model; leave out to replay from the cache only */
  live?: Model;
  /** tells the ledger which run and turn the next request belongs to */
  onTurn?: (run: string, turn: number) => void;
}

/** A model that answers from the cache when it has the turn, and asks the real one (then saves it) when it does not. */
export function cachedModel(o: CachedModelOptions): Model {
  let turn = 0;
  return {
    label: o.live ? o.live.label : `replay of ${o.provider.model} from cache`,
    async chat(messages, tools) {
      turn++;
      const file = join(o.dir, `${o.run}.${turn}.json`);
      const hash = createHash("sha256").update(canonical(requestBody(o.provider, messages, tools))).digest("hex");
      if (existsSync(file)) {
        const entry = JSON.parse(readFileSync(file, "utf8")) as Entry;
        if (entry.request_sha256 === hash) return entry.reply;
        if (!o.live) throw new Error(`replay diverged at ${o.run} turn ${turn}: the request is not the one that was recorded`);
      } else if (!o.live) {
        throw new Error(`${o.run} turn ${turn} is not in the cache; the live run did not get this far`);
      }
      o.onTurn?.(o.run, turn);
      let reply: ModelReply;
      try {
        reply = await o.live!.chat(messages, tools);
      } catch (e) {
        if (!(e instanceof EmptyAnswerError)) throw e;
        reply = await o.live!.chat(messages, tools); // an empty answer gets one more try, then it is a failure
      }
      const entry: Entry = { run: o.run, turn, model: o.provider.model, request_sha256: hash, reply };
      mkdirSync(o.dir, { recursive: true });
      writeFileSync(file, `${JSON.stringify(entry, null, 1)}\n`);
      return reply;
    },
  };
}

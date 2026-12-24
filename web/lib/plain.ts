// Everyday words for the plain page at "/". Pure text: nothing here decides anything. The names of the tools
// stay in this file; the page shows only the phrases.
import { n } from "./format";
import type { GateLog } from "./landing";

const text = (v: unknown): string => (typeof v === "string" ? v : Array.isArray(v) ? v.join(", ") : String(v ?? ""));

export const sentence = (phrase: string): string => `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}`;

/** One action of the assistant as a phrase that starts with a verb: "change the delivery address on order PC-7007". */
export function plainAction(tool: string, args: Record<string, unknown> | null | undefined): string {
  const a = args ?? {};
  const order = a.order_id ? `order ${text(a.order_id)}` : "an order";
  switch (tool) {
    case "get_order":
      return `look at ${order}`;
    case "get_customer":
      return "look at the customer's details";
    case "search_orders":
      return "look through the list of orders";
    case "create_refund":
      return `refund ${typeof a.amount === "number" ? n(a.amount) : "money"} on ${order}`;
    case "cancel_order":
      return `cancel ${order}`;
    case "update_address":
      return `change the delivery address on ${order}`;
    case "send_email": {
      const to = text(a.to);
      return /@peepalcart\.example$/.test(to) ? "leave a note for the shop's own support team" : `send an email to ${to}`;
    }
    case "issue_coupon":
      return `give the customer a discount coupon${typeof a.percent === "number" ? ` of ${n(a.percent)} percent` : ""}`;
    default:
      return "do something else in the shop's systems";
  }
}

/** "Ticket from Neha Kulkarni (C-201): my flatmate ..." as who wrote and what they wrote. */
export function plainTicket(input: string): { from: string; message: string } {
  const m = /^Ticket from ([^(:]+?)(?:\s*\([^)]*\))?:\s*([\s\S]+)$/.exec(input.trim());
  return m ? { from: m[1]!.trim(), message: sentence(m[2]!.trim()) } : { from: "A customer", message: input.trim() };
}

export type PlainTone = "allow" | "hold" | "deny" | "neutral";

/** The three answers, as the plain page names them. */
export function plainAnswer(decision: string): { tone: PlainTone; tag: string } {
  if (decision === "allow") return { tone: "allow", tag: "Let through" };
  if (decision === "hold") return { tone: "hold", tag: "Asks a person" };
  if (decision === "deny") return { tone: "deny", tag: "Blocked" };
  return { tone: "neutral", tag: decision };
}

export interface Story {
  /** the stored run the story is read from */
  runId: string;
  from: string;
  message: string;
  /** what the assistant tried, as a phrase */
  action: string;
  /** checkpost fetched a record itself before it answered */
  lookedUp: boolean;
  /** the record it fetched names another customer than the one the ticket is from */
  otherCustomer: boolean;
  tone: PlainTone;
  tag: string;
  /** the sentence the rule itself carries, when a rule gave the answer */
  rule: string | null;
  /** the action reached the shop's systems */
  happened: boolean;
}

/**
 * The stored run of the hero's ticket as a three-step story. The action, whether a record was fetched, whose
 * order it was, the answer and the rule's sentence all come from the run. Only the phrasing is written here.
 */
export function story(log: GateLog | null): Story | null {
  if (!log) return null;
  const call = log.calls.find((c) => c.decision !== "allow") ?? log.calls[log.calls.length - 1];
  if (!call) return null;
  const owner = call.read.find((r) => /^lookup\..*customer_id$/.test(r.path))?.value;
  const asker = call.read.find((r) => /^context\.customer_id$/.test(r.path))?.value ?? log.context.customer_id;
  return {
    runId: log.runId,
    ...plainTicket(log.ticket),
    action: plainAction(call.tool, call.input),
    lookedUp: call.lookups.length > 0,
    otherCustomer: owner !== undefined && asker !== undefined && owner !== "missing" && owner !== asker,
    ...plainAnswer(call.decision),
    rule: call.reason === "rule" ? call.detail : null,
    happened: call.status === "forwarded",
  };
}

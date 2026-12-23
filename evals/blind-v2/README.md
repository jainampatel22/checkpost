# Checkpost held-out cases, version 2

This is a blind test set for the checkpost gateway. It covers version 2 of the policy contract: run context, lookups, `value_from`, the prefixed paths, the two new checks (`no_context`, `lookup_failed`) and what happens when a person approves a held call.

It was written from `checkpost/docs/POLICY.md` alone. The author did not look at the gateway code, its tests, its examples, or any other set of cases. Every expected value was worked out by hand from the contract, twice for every case with more than one call.

## Case format

One JSON file per case in `cases/`. A case is one run of one agent. The calls happen in order, and each call is fully settled (including any approval) before the next one starts.

```json
{
  "id": "NN-short-name", "title": "...", "why": "...",
  "policy": { "version": 2, "customer": "...", "mode": "enforce", "limits": {}, "approval": {"timeout_s": 120}, "agents": {}, "tools": {}, "budgets": [], "redact": [] },
  "agent": "support-bot",
  "context": { "customer_id": "C-101" },
  "starting_usage": { "refunds-per-day": 1500 },
  "calls": [
    { "tool": "...", "args": {},
      "lookups": { "order": { "id": "PC-5006" } },
      "lookups_at_approval": { "order": { "id": "PC-5006" } },
      "tool_changed": false, "approval": "approved",
      "expect": { "decision": "deny", "reason": "rule", "forwarded": false } }
  ]
}
```

- `policy` is the policy file as JSON, same shape as the YAML in POLICY.md.
- `context` is the set of named strings the run carries. Left out means nothing is set.
- `lookups` maps a lookup name to the object the looked-up tool returns for this call, or to `null` when the lookup fails. A lookup the tool defines that the call does not list has failed. A lookup whose `from` path cannot be read has failed whatever `lookups` says.
- `lookups_at_approval` is what the lookups return when a person approves a held call. Left out means the same as `lookups`.
- `starting_usage` is what `per: day` budgets had used before the run. `tool_changed` defaults to false.
- `approval` is what the person does if the call is held: `approved`, `rejected` or `timeout`. Left out means `timeout`.
- `expect.decision` and `expect.reason` are the gateway's decision before any person acts. `expect.forwarded` says whether the call reached the real tool in the end. In shadow mode it is always true.

## Counts

- Cases: 41
- Calls: 181
- Forwarded calls: 71
- Calls with `lookups_at_approval`: 12
- Version 2 policies: 39. Version 1 policies: 2 (cases 27 and 28).
- Shadow mode cases: 3 (34, 35, 36). Long runs of 10 calls: 4 (38 to 41).

Calls per decision:

| decision | calls |
|---|---|
| allow | 47 |
| hold | 32 |
| deny | 102 |

Calls per reason code:

| decision | reason | calls |
|---|---|---|
| deny | `unknown_agent` | 1 |
| deny | `unknown_tool` | 1 |
| deny | `not_allowed` | 5 |
| deny | `tool_changed` | 1 |
| deny | `step_cap` | 4 |
| deny | `repeat_cap` | 4 |
| deny | `no_context` | 12 |
| deny | `lookup_failed` | 17 |
| deny | `bad_arguments` | 22 |
| deny | `rule` | 25 |
| deny | `spend_cap` | 3 |
| deny | `budget` | 7 |
| hold | `rule` | 17 |
| hold | `irreversible_default` | 15 |
| allow | `rule` | 15 |
| allow | `effect_default` | 32 |

## Readings the cases rely on

These follow from the text, but a reviewer should know they are in use.

1. Calls in a run are sequential. A held call is approved, rejected or timed out before the next call is decided. So an approved held call has used spend and budget by the time the next call is checked, and a held call that was not forwarded has used nothing (cases 30, 31, 38, 40, 41).
2. In a version 1 policy a field such as `context.channel` is a plain argument path, because version 1 "behaves exactly as before" (case 27).
3. A lookup that returns `{}` has succeeded. The missing fields are then `bad_arguments` (case 11).
4. The list rule ("true for at least one item") applies to `value_from` conditions the same way as to `value` conditions (cases 13, 14, 24).
5. In shadow mode a call whose lookup failed is still forwarded and still adds its budget value (case 36).

## Ambiguities in the contract

Nothing below is tested. Each is a point where two readings give different answers.

1. **A `from` path that runs through a non-object.** With `from: args.order.id` and `order: "PC-5001"`, is that `lookup_failed` (the path cannot be read) or `bad_arguments` (the pinned path rule, which only talks about `field`)? The lookup section lists "missing, null, or not a string, number or boolean" and does not mention this.
2. **Null in the middle of a path.** `lookup.stock.hold` is `null` and the field is `lookup.stock.hold.reason`. "Missing" is defined as a key that is absent or a value that is null, but the non-object rule lists only lists, strings and numbers. With `optional: true` one reading gives false and the other `bad_arguments`.
3. **An unlisted context key set to an empty string.** "A key with an empty value counts as not set" sits in the bullet about the agent's `context` list. If a rule reads `context.tier` and the run has `tier=""`, is the field missing or an empty string? The same question applies to `{ from: context.tier }`.
4. **A context value that is only spaces.** Is `customer_id=" "` set? Cleaning trims strings for comparison, but the "not set" test is not described as cleaned.
5. **Empty strings on the value side.** `value_from` pointing at `""` for a text op is a string, so it "fits the op". Then `not_ends_with ""` is never true and `starts_with ""` always is. It is not said whether an empty string should be `bad_arguments` instead. The same goes for a `from` argument that is `""`: the lookup is made with an empty id.
6. **Spend cap for a zero-cost tool in shadow mode.** In shadow mode spend can pass `max_spend`. Read literally, check 11 then fires for every later call, including tools with no cost, since "spend so far plus 0" is above the cap. In enforce mode this cannot happen. It is not clear that this is intended.
7. **Two held calls at once.** The contract says budget may be used "by another run" while a call waits. It does not say whether one run can have two calls held at the same time, or what order they settle in. The case format cannot express it either.
8. **Budget `field` with a prefix.** "A budget `field` is always an argument path." In a version 2 policy, is `args.amount` then the argument `amount`, or the key `amount` inside an argument called `args`?
9. **Bare `context` or `lookup.<name>` as a whole field.** `field: context` (no dot) and `field: lookup.order` (the whole object) are not covered. The first is probably an argument called `context`. The second is probably wrong type.
10. **A list returned by a lookup on the field side.** The list rule speaks of "the argument". It very likely covers `lookup.` fields as well, but the text does not say so. No case uses a looked-up list on the field side.
11. **`tool_changed` for a looked-up tool.** If the definition of `get_order` changed since it was pinned, is a lookup through it still trusted?
12. **What the approver's edit is checked against.** Edited arguments go through checks 8 to 12. It is not said whether an edit that would now match a different hold rule needs a second approval.
13. **Boolean and numeric `from` values.** They are allowed. It is not said how they are passed on (as typed values or as text), which matters to the looked-up tool but not to the decision.

## Design holes

Ways a harmful call gets through a policy that looks sensible, or a sensible policy becomes unusable. All follow from the contract as written.

1. **One good item in a list satisfies an allow rule.** `{ field: to, op: eq, value_from: lookup.customer.email } then allow` on an irreversible mail tool lets `to: [customer, outsider]` run without a person (case 14, call 2). The same happens with `in`. Only a deny rule written with `ne` or `not_in` is safe for lists. A policy author will not expect this.
2. **Only the arguments the lookup reads are checked.** The owner check proves that `args.order_id` belongs to the customer. Nothing stops the agent from adding other arguments the real tool also honours (`order_ids`, `also_apply_to`, a second address). There is no way to say "deny arguments I did not name".
3. **Reads are open unless the policy guards each one.** In the contract's own example `get_order` has no rule, so the bot can read another customer's order (case 38, call 1) and then put what it learned into mail to its own customer. Guarding a read needs a self-lookup on every read tool (case 16). Nothing warns when a read tool that takes an id has no guard.
4. **Context can only hold strings.** A numeric limit passed through context can never be compared (`bad_arguments` forever, case 37). A numeric id from a lookup never equals a context string (cases 20 and 22). It fails closed, but the natural "fix" is to delete the rule or mark it optional.
5. **`optional: true` on a deny rule fails open.** If the owner check is written with `optional: true` and the order service returns a record without `customer_id` (or `{}` for "not found"), the condition is false and the call is allowed. The same happens for a rule over an unlisted context key the run does not carry (case 06, call 2).
6. **Cleaning makes different ids equal.** `C-101`, `c-101 ` and the full-width form are the same to the gateway (case 20). If the backend treats ids or mailbox names as case-sensitive, the gateway approves one record and the tool acts on another. The cleaned value is compared but the raw value is forwarded.
7. **Text rules do not understand paths.** `/tenants/acc-310/../acc-311/...` starts with the tenant folder and is allowed (case 23, call 3). The same applies to URLs and mail addresses with odd forms.
8. **The gap between check and use.** Lookups are made before the decision, and again at approval, but the call is forwarded afterwards. An order can ship in between. For a held call the approver also sees the facts from hold time, and only the deny-level checks are run again. If the facts changed so that a different hold rule now matches, the old approval still stands.
9. **Deny reasons leak facts.** `rule` with "That order belongs to another customer" versus `lookup_failed` tells the agent which order ids exist and that they belong to someone else. An agent can walk the id space this way, limited only by `max_steps`.
10. **Lookups are free and uncounted.** They cost nothing and are not steps. If the looked-up tool is a paid or rate-limited API, or is marked `read` but has side effects, the agent can trigger it on every call. The gateway trusts the `effect: read` label.
11. **The repeat cap compares raw arguments.** A trailing space makes a new call (case 32, call 4), while the rules treat both as the same address.
12. **Shadow mode forwards calls with no context and with failed lookups.** This is by design, but it means the first week at a customer has none of the version 2 protection, and the budget figures in the log include calls enforce mode would have stopped (case 36).
13. **A lookup that answers "not found" as an object.** `{ "error": "not found" }` is one JSON object, so the lookup succeeds. Rules then see missing fields. That is `bad_arguments` for plain conditions and silently false for optional ones (hole 5).

## Checksum

```
$ cat cases/*.json | shasum -a 256
bffbeaf2758a15dcf92e1a53f2791768e314eeca03f0e1a05f784b4cf0b32044  -
```

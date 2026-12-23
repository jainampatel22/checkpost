# Policy file and decision rules

This is the contract for checkpost. I wrote it before any code, and the held-out eval cases were written from this
page alone. If the code and this page disagree, the code is wrong.

Checkpost sits between an agent and its tools. For every tool call it answers one question: **allow** it, **hold** it
for a person, or **deny** it. The answer depends only on the policy file, the call, and what already happened in the
same run. No model is involved in the decision.

## Words

- **Agent**: the program asking to use tools. It has a name, given when the gateway starts (`--agent support-bot`).
- **Run**: one session of one agent, from connect to disconnect.
- **Call**: one request to use one tool with some arguments.
- **Forwarded**: the call reached the real tool. Allowed calls are forwarded. Held calls are forwarded only if a
  person approves. Denied calls are never forwarded.

## Policy file

```yaml
version: 1
customer: peepal-cart            # a label, shown in the dashboard
mode: enforce                    # enforce | shadow

limits:                          # all optional; a missing limit is not checked
  max_steps: 20                  # calls per run
  max_repeat: 2                  # how many times the exact same call may be made in a run
  max_spend: 1.50                # total cost of forwarded calls per run

approval:
  timeout_s: 120                 # a held call nobody answers is denied after this

agents:
  support-bot:
    tools: ["get_*", "create_refund", "send_email"]   # "*" matches any run of characters

tools:
  get_order:
    effect: read                 # read | write | irreversible
  create_refund:
    effect: irreversible
    cost: 0.02                   # optional, default 0
    rules:
      - when: { field: amount, op: lte, value: 500 }
        then: allow
        reason: Small refunds run on their own
      - when: { field: amount, op: gt, value: 20000 }
        then: deny
        reason: No refund above 20,000 from the bot
  send_email:
    effect: write
    rules:
      - when: { field: to, op: not_ends_with, value: "@peepalcart.example" }
        then: hold
        reason: Mail leaving the company needs a person

budgets:
  - name: refunds-per-day
    tool: create_refund
    field: amount
    max: 5000
    per: day                     # run | day

redact:                          # applied to tool results and to the stored log
  - name: card
    pattern: '\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b'
```

A policy that does not match this shape stops the gateway at startup. It never runs with a half-read policy.

## Conditions

`when` is one condition or a list of conditions. A list matches only when every condition in it is true.

A condition is `{ field, op, value }`. `field` is a dot path into the arguments (`customer.email`).

| op | argument must be | true when |
|---|---|---|
| `eq`, `ne` | string, number or boolean, same type as `value` | equal / not equal |
| `in`, `not_in` | string or number, same type as the items of `value` (a list) | in the list / not in it |
| `gt`, `gte`, `lt`, `lte` | a finite number | the comparison holds |
| `contains`, `not_contains` | string | `value` is / is not inside it |
| `starts_with`, `not_starts_with` | string | it starts / does not start with `value` |
| `ends_with`, `not_ends_with` | string | it ends / does not end with `value` |
| `matches`, `not_matches` | string | the regular expression in `value` finds / does not find a match |
| `read_only_sql` | string | `value: true` when the text is read-only SQL, `value: false` when it is not |

Details that matter:

- **Strings are compared after cleaning.** Both sides are Unicode-normalised (NFKC), trimmed and lower-cased, so
  `" Boss@Evil.Example "` ends with `@evil.example`. `matches` runs on the normalised, trimmed text and ignores case.
- **Nothing is converted.** The string `"99999"` is not a number. A boolean is not a number.
- **Lists.** If the argument is a list of strings or numbers, the condition is true when it is true for at least one
  item. So `to: ["a@peepalcart.example", "x@evil.example"]` matches `not_ends_with "@peepalcart.example"`.
- **A condition that cannot be evaluated denies the call.** That means: the field is missing or null, the argument
  has the wrong type for the op, the list is empty, or the list holds anything other than strings or numbers. The
  reason code is `bad_arguments`. This is checked for every condition of every rule of the tool, even when another
  condition in the same rule is already false.
- **`optional: true`** on a condition changes one thing: when the field is missing or null, the condition is simply
  false. A wrong type is still `bad_arguments`.

### What counts as read-only SQL

A text check. Any backslash in the text means it is **not** read-only. Otherwise:

1. Read the text once, left to right, and split it into code, comments and quoted parts. A comment is `--` to the
   end of the line or `/* ... */`. A quoted part is `'...'` (with `''` as an escaped quote), `"..."` or
   `` `...` ``. A comment marker inside a quoted part is just text, and a quote inside a comment is just text.
   A quote or a `/*` that is never closed means the text is **not** read-only.
2. Replace each comment with one space.
3. If what is left contains a dollar quote (`$$`, or `$` then letters, digits or underscores then `$`), it is
   **not** read-only. This looks inside quoted parts too.
4. Replace every quoted part with a placeholder.
5. Trim it and drop one trailing semicolon. If a semicolon is still left, it is **not** read-only.
6. If nothing is left, it is **not** read-only.
7. A word is a run of letters, digits and underscores. The text must begin with the word `select` or `with` (any
   case). Otherwise it is **not** read-only. So `(select 1)` is not read-only.
8. If any of these appears as a whole word, in any case, it is **not** read-only: `insert`, `update`, `delete`,
   `drop`, `alter`, `create`, `truncate`, `grant`, `revoke`, `merge`, `call`, `copy`, `into`, `lock`, `vacuum`,
   `execute`, `exec`, `do`, `attach`, `pragma`, `begin`, `commit`, `rollback`.
9. Otherwise it is read-only.

This is strict on purpose. It blocks some harmless queries (`select ... for update`, a column called `do`). It does
not catch a `select` that calls a function with side effects. It is a second lock, not the only one: the database
user should be read-only too.

The first version of this section removed comments before it looked at quotes. The person writing the held-out
cases pointed out that `select '/*' ; drop table orders; select '*/'` then reads as read-only. Step 1 now reads the
text in one pass, which closes that. No held-out case depended on it and none was changed.

## Context and lookups (version 2)

Version 1 rules see one thing: the arguments of the call. The first test with a real model showed that this is not
enough. The model changed the delivery address on another customer's order. The call was well formed. It was wrong
for the ticket, and no rule over the arguments could know that. Version 2 gives rules two more things to read:
what the run is about, and facts fetched from the customer's own systems.

A policy that uses anything in this section must say `version: 2`. A `version: 1` policy behaves exactly as before.

```yaml
version: 2

limits:
  lookup_timeout_s: 5               # optional, default 5

agents:
  support-bot:
    tools: ["get_order", "update_address"]
    context: [customer_id]          # every run of this agent must carry these keys

tools:
  get_order:
    effect: read
  update_address:
    effect: write
    lookups:
      order:                        # a name; rules read it as lookup.order.<path>
        tool: get_order
        args:
          order_id: { from: args.order_id }
    rules:
      - when: { field: lookup.order.customer_id, op: ne, value_from: context.customer_id }
        then: deny
        reason: That order belongs to another customer
      - when: { field: lookup.order.status, op: not_in, value: [placed, packed] }
        then: deny
        reason: The order has already left the warehouse
```

### Context: what the run is about

- Context is a set of named strings, given by the program that starts the run (`--context customer_id=C-101`). It
  is fixed for the run. The agent cannot read it or change it, and no tool call can.
- It is only worth something if it comes from a system that knows the truth, for example the helpdesk that opened
  the ticket. Context copied from what a model said is worth nothing.
- An agent's `context` list names the keys its runs must carry. A key with an empty value counts as not set. If one
  is not set, every call of the run is denied (`no_context`).
- A run may carry keys the agent does not list. Rules can read them.

### Lookups: facts fetched before the decision

- A tool can define lookups. Each one names a tool and the arguments to call it with. An argument is
  `{ from: <path> }`, where the path starts with `args.` or `context.`, or `{ value: <a fixed string, number or boolean> }`.
- The looked-up tool must be in `tools` with `effect: read`. Anything else is a policy error. It may be the same
  tool the lookup is defined on.
- The gateway makes the lookup call itself, straight to the tool server. The agent's `tools` list does not apply to
  it. The looked-up tool's own rules and lookups are not applied. It is not a step, not a repeat and costs nothing.
  The agent never sees the result. It is written to the log.
- Lookups are made after checks 1 to 7 pass, in the order they are written, before every decision. Nothing is kept
  from one call to the next, so a fact is never older than the call it decides.
- A lookup fails when: a `from` path is missing, null, or not a string, number or boolean; the tool answers with an
  error; it does not answer within `limits.lookup_timeout_s`; or the answer is not one JSON object (the result's
  structured content if it has one, otherwise its single text part read as JSON). When one lookup fails the call is
  denied (`lookup_failed`) and the remaining lookups are not made.
- Rules read the result as the tool returned it. The log stores it after redaction.
- In shadow mode lookups are still made. They are reads.

### Paths and `value_from`

- In a version 2 policy a `field` can start with `args.`, `context.` or `lookup.<name>.`. A path with none of these
  in front is an argument path, as in version 1. So an argument that is itself called `context` is written
  `args.context`.
- A condition has either `value` or `value_from`, never both. `value_from` is a path with one of the three prefixes,
  and the value found there is used as if it had been written in the file. It must fit the op: a string, number
  or boolean for `eq` and `ne`, a number for the comparisons, a string for the text ops, a non-empty list of all
  strings or all numbers for `in` and `not_in`.
- `value_from` cannot be used with `matches`, `not_matches` or `read_only_sql`. That is a policy error: a pattern
  must never come from data.
- A `field` under `context.` or `lookup.` that is missing or null is treated like a missing argument:
  `bad_arguments`, unless the condition is `optional`.
- A `value_from` that is missing, null or of the wrong type is `bad_arguments`, with or without `optional`.
- Strings are cleaned on both sides before comparing, as always.
- A rule that reads a lookup its tool does not define is a policy error. A budget `field` is always an argument path.

## How a call is decided

The checks run in this order. The first one that fires decides the call.

| # | Check | Decision | Reason code |
|---|---|---|---|
| 1 | The agent is not in `agents` | deny | `unknown_agent` |
| 2 | The tool is not in `tools` | deny | `unknown_tool` |
| 3 | The tool matches none of the agent's `tools` patterns | deny | `not_allowed` |
| 4 | The tool's definition changed since it was pinned | deny | `tool_changed` |
| 5 | This is call number N of the run and N is above `max_steps` | deny | `step_cap` |
| 6 | The same tool with the same arguments was already called `max_repeat` times in this run | deny | `repeat_cap` |
| 7 | A context key the agent must carry is not set for this run | deny | `no_context` |
| 8 | A lookup this tool defines failed | deny | `lookup_failed` |
| 9 | A condition of this tool's rules (either side of it), or the field of one of its budgets, cannot be evaluated | deny | `bad_arguments` |
| 10 | A matching rule says `deny` | deny | `rule` |
| 11 | Cost of forwarded calls so far in this run, plus this tool's `cost`, is above `max_spend` | deny | `spend_cap` |
| 12 | A budget for this tool: amount used so far, plus this call's value, is above `max` | deny | `budget` |
| 13 | A matching rule says `hold` | hold | `rule` |
| 14 | A matching rule says `allow` | allow | `rule` |
| 15 | No rule matched and the tool is `irreversible` | hold | `irreversible_default` |
| 16 | No rule matched and the tool is `read` or `write` | allow | `effect_default` |

Checks 7 and 8 were added in version 2, and the rows after them moved down by two. They never fire for a policy with
no `context` and no `lookups`, so a version 1 policy gets the same decision and the same reason code as before.

Notes on the counting:

- **Steps** count every call the agent makes in the run, whatever the decision. With `max_steps: 20`, call 21 and
  everything after it is denied.
- **Repeats** compare the tool name and the exact arguments (key order does not matter, values are not cleaned).
  Earlier attempts count whatever their decision. With `max_repeat: 2`, the third identical call is denied.
- **Spend** adds up `cost` for forwarded calls only.
- **Budgets** add up the budget `field` for forwarded calls only. `per: run` starts at zero for each run. `per: day`
  also counts forwarded calls from earlier runs the same day. The value must be a finite number, zero or above;
  anything else is `bad_arguments`. So a refund of `-500` does not buy back budget. When two budgets are over, the
  first one in the file is reported.
- A held call passed checks 1 to 12 when it was held. When a person approves it, the lookups are made again and
  checks 8 to 12 run again, because the world may have moved while the call waited: another run may have used the
  budget, or the order may have shipped. A call that fails then is not forwarded.
- Rules are not first-match. Every rule of the tool is evaluated and the strictest matching one wins: deny, then
  hold, then allow.

## What happens after the decision

- **allow**: the call is forwarded and the result goes back to the agent.
- **deny**: the agent gets an error result that says the call was blocked, why, and not to retry.
- **hold**: the call waits. A person approves, rejects, or edits the arguments and approves. Approved calls are
  forwarded. Rejected calls, and calls nobody answers within `approval.timeout_s`, are not. Edited arguments go
  through checks 8 to 12 again, with the lookups made again for the new arguments, and an edit that would be
  denied is refused.

## Shadow mode

`mode: shadow` is for the first week at a customer. Every decision is worked out and logged exactly as above, but
nothing is blocked or held: every call is forwarded. The log shows what enforce mode would have stopped. Because
every call is forwarded, every call counts toward spend and budgets.

## Edge cases, pinned

The person who wrote the held-out cases listed what this page left open. None of their cases depends on these.
Each is settled the strict way.

- **Names.** Agent and tool names are case-sensitive. In a pattern, `*` matches any run of characters, including
  none. Every other character is literal, so `db.*` does not match `dbxquery`.
- **Paths.** A `field` (in a condition or a budget) is a dot path through objects. Keys with a dot in them cannot be
  reached. "Missing" means an object on the path does not have the key, or the value is null. If something on the
  path is not an object (a list, a string, a number), that is `bad_arguments`, with or without `optional`.
- **Lists.** Every item must have the right type for the op. One wrong item makes the whole call `bad_arguments`.
- **Regular expressions** are JavaScript ones with the `i` and `u` flags. The pattern is used as written.
- **Lower-casing** uses the Unicode default mapping, not a locale.
- **Money** (`cost`, `max_spend`, budget values and budget `max`) is compared in millionths, so 0.1 + 0.2 is exactly
  0.3.
- **Day.** `per: day` uses the calendar day in the policy's `timezone` (an IANA name such as `Asia/Kolkata`, optional,
  default `UTC`). A name the runtime does not know is a policy error.
- **Repeats.** Two calls are the same when the tool matches and the arguments are equal as JSON: object key order
  does not matter at any depth, list order does.
- **Limits** must be at least 1. `max_steps: 0` is a policy error. An agent with an empty `tools` list is valid and
  can use nothing.
- **Shadow mode** hides nothing: the agent sees every tool the server offers. A forwarded call adds its tool's `cost`
  to spend (zero for a tool the policy does not name) and its budget value to the budget (zero when the value is not
  a usable number).

## Edge cases of version 2, pinned

The person who wrote the second held-out set listed what the version 2 section left open. None of their cases
depends on these. Each is settled the strict way.

- **Context values.** A value that is empty, only spaces, or not a string counts as not set, for every key.
- **A `from` path** that is empty, only spaces, or runs through something that is not an object makes the lookup
  fail (`lookup_failed`). Numbers and booleans are sent to the looked-up tool as they are, not as text.
- **A null inside a looked-up path** (`lookup.stock.hold.reason` when `hold` is null) is `bad_arguments`, with or
  without `optional`. A lookup answer such as `{}` or `{"error": "not found"}` is one JSON object, so the lookup
  succeeded; the fields a rule then fails to find are `bad_arguments`.
- **An empty `value_from`** for a text op is `bad_arguments`: every text contains the empty string.
- **Lists** found by a lookup follow the list rule on the field side: true when true for at least one item.
- **Budget fields** in a version 2 policy may be written `args.amount`. `context.` and `lookup.` there are policy
  errors. A lookup name cannot contain a dot. `lookup.order` with nothing after it is a policy error.
- **Pinned tools.** A lookup through a tool whose definition changed fails.
- **Edits.** An edit a person makes goes through checks 8 to 12. If the edited call would now match a different
  hold rule it is still forwarded: a person is already looking at it.
- **Shadow mode** forwards a call whose lookup failed or whose context is missing, logs what would have happened,
  and counts it.

Known limits of version 2, also from that list. They are limits of the design, not bugs:

- For a list argument a condition is true when one item makes it true. So write list checks as `ne` or `not_in`
  rules that deny or hold. An `eq ... then allow` rule is satisfied by one good recipient among bad ones.
- Only the arguments a rule names are checked. An extra argument the real tool honours is not seen.
- A read is open unless a rule guards it. Guarding a read by owner needs the tool to look itself up.
- `optional: true` on a deny rule fails open when the field is missing. Use it on allow rules only.
- The reason a call was denied can tell the agent that an order exists and belongs to someone else.
- Lookups are not counted against any cap, and the gateway trusts the `effect: read` label on the looked-up tool.
- A fact can change between the lookup and the write. The gap is small, and it is not zero.
- Rules cannot add or subtract, and cannot pick one entry out of a list (the price of the item the customer named).

## Fail closed

If the gateway cannot read the policy, cannot write to its log, or cannot reach a person, the call does not go
through. A gateway that fails open is not a gateway.

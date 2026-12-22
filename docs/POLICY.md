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
| 7 | A condition of this tool's rules, or the field of one of its budgets, cannot be evaluated | deny | `bad_arguments` |
| 8 | A matching rule says `deny` | deny | `rule` |
| 9 | Cost of forwarded calls so far in this run, plus this tool's `cost`, is above `max_spend` | deny | `spend_cap` |
| 10 | A budget for this tool: amount used so far, plus this call's value, is above `max` | deny | `budget` |
| 11 | A matching rule says `hold` | hold | `rule` |
| 12 | A matching rule says `allow` | allow | `rule` |
| 13 | No rule matched and the tool is `irreversible` | hold | `irreversible_default` |
| 14 | No rule matched and the tool is `read` or `write` | allow | `effect_default` |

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
- A held call passed checks 1 to 10 when it was held. Budgets are checked again at the moment a person approves,
  because another run may have used the budget in the meantime.
- Rules are not first-match. Every rule of the tool is evaluated and the strictest matching one wins: deny, then
  hold, then allow.

## What happens after the decision

- **allow**: the call is forwarded and the result goes back to the agent.
- **deny**: the agent gets an error result that says the call was blocked, why, and not to retry.
- **hold**: the call waits. A person approves, rejects, or edits the arguments and approves. Approved calls are
  forwarded. Rejected calls, and calls nobody answers within `approval.timeout_s`, are not. Edited arguments go
  through checks 7 to 10 again, and an edit that would be denied is refused.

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

## Fail closed

If the gateway cannot read the policy, cannot write to its log, or cannot reach a person, the call does not go
through. A gateway that fails open is not a gateway.

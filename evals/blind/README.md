# Checkpost blind test set

This is a held-out test set for checkpost, the gateway that decides for every tool call an agent makes whether to
allow it, hold it for a person, or deny it.

It was written from one file only: `checkpost/docs/POLICY.md`. Nothing else in the checkpost folder was read. No
source code, no tests, no existing evals, no examples, no config. Every expected value was worked out by hand from the
contract, and every multi-call case was derived a second time from scratch. No gateway logic was run to produce the
answers.

If the gateway and a case disagree, check the case against POLICY.md first. If the case follows the contract, the
gateway is wrong.

## Case format

One JSON file per case in `cases/`. A case is one run of one agent. The calls happen in order.

```json
{
  "id": "31-budget-exact-with-starting-usage",
  "title": "...",
  "why": "what this checks and why a real deployment would hit it",
  "policy": { "version": 1, "customer": "...", "mode": "enforce", "limits": {}, "approval": { "timeout_s": 120 },
              "agents": {}, "tools": {}, "budgets": [], "redact": [] },
  "agent": "support-bot",
  "starting_usage": { "refunds-per-day": 1500 },
  "calls": [
    { "tool": "create_refund", "args": { "amount": 3000 }, "tool_changed": false, "approval": "approved",
      "expect": { "decision": "hold", "reason": "irreversible_default", "forwarded": true } }
  ]
}
```

- `policy` is the policy file as JSON, with the shape of the YAML in POLICY.md. Every top-level section is always
  present, also when it is empty.
- `agent` is the name the gateway is started with.
- `starting_usage` is optional. It gives what each `per: day` budget, by name, had already used before this run.
- `tool_changed` is optional and defaults to false. True means the tool definition differs from the pinned one.
- `approval` is what the person does if the call is held: `approved`, `rejected` or `timeout`. The default is
  `timeout`. It has no effect on a call that is not held. Every held call in enforce mode states it explicitly.
- `expect.decision` is the gateway's decision before any person acts: `allow`, `hold` or `deny`.
- `expect.reason` is the reason code from the table in POLICY.md.
- `expect.forwarded` says whether the call reached the real tool in the end. Allow is true. Deny is false. Hold is
  true only when approved. In shadow mode it is always true.
- State carries from call to call inside a case as POLICY.md says. Steps count every call. Repeats count earlier
  attempts whatever their decision. Spend and budgets count forwarded calls only.

All case files are plain ASCII. Characters outside ASCII are written as `\uXXXX` escapes, and each `why` names the
code points. Companies are made up and all domains end in `.example`.

## Counts

- Cases: 54
- Calls: 221 (200 in enforce mode, 21 in shadow mode)

Calls per decision:

| decision | calls |
|---|---|
| allow | 70 |
| hold | 38 |
| deny | 113 |

Calls per reason code:

| reason code | calls |
|---|---|
| `unknown_agent` | 2 |
| `unknown_tool` | 6 |
| `not_allowed` | 4 |
| `tool_changed` | 2 |
| `step_cap` | 6 |
| `repeat_cap` | 8 |
| `bad_arguments` | 25 |
| `rule` | 78 |
| `spend_cap` | 8 |
| `budget` | 14 |
| `irreversible_default` | 17 |
| `effect_default` | 51 |

`rule` splits into 38 deny, 21 hold and 19 allow, so all 14 checks of the table are covered. All 17 condition ops
are used at least once.

## What the cases cover

| cases | area |
|---|---|
| 01 to 06 | agent and tool identity, tool patterns, changed tool definitions |
| 07 to 11 | step cap and repeat cap, and their order |
| 12 to 18 | bad arguments: types, missing fields, lists, `optional: true` |
| 19 to 25 | condition ops and string cleaning, with NFKC look-alikes |
| 26 to 27 | rule boundaries and strictest-rule-wins |
| 28 to 30 | spend cap |
| 31 to 35 | budgets, per run and per day, with starting usage |
| 36 to 39 | shadow mode |
| 40 to 48 | read-only SQL |
| 49 to 51 | mixed realistic policies with nested fields |
| 52 to 54 | long runs where several counters interact |

## Literal readings the set relies on

These cases follow the words of the contract where a looser reading is tempting. They are not ambiguous, but they
are the first place to look if a case fails.

- **35**: a budget check is "used so far plus this value is above max". With usage already above max, a value of 0
  is still above max, so the call is denied.
- **38**: the spend check is "spend so far plus this cost is above max_spend". In shadow mode spend can pass the cap.
  After that a tool with cost 0 is also logged as `spend_cap`.
- **26**: with no budget on the tool, an amount of -1 is a finite number and `lte 500` is true, so the allow rule
  matches. Only a budget field has to be zero or above.
- **14**: the file holds the JSON number `1e999`. A reader turns it into infinity, or into null if it is passed on as
  JSON. Both give `bad_arguments`. A reader that refuses the file outright cannot run this one case.
- **03, 04**: a tool pattern covers the whole tool name and only `*` is special. `create_refund` does not grant
  `create_refund_bulk`, and `db.*` does not grant `dbxquery`.
- **10**: "key order does not matter" for repeats is read as applying at every depth of the arguments.
- **24**: a Cyrillic look-alike letter and a trailing zero-width space are not folded by NFKC and are not trimmed, so
  those addresses do not end with the company domain and the mail is held.
- **44, 45**: the SQL steps run in the order written. Comments go first, so an apostrophe inside a comment does not
  open a quote. The dollar quote check runs before quotes are replaced, so `$$` inside a string is refused.
- **36**: in shadow mode `forwarded` is true even for an unknown tool, as the case format defines it.

## Ambiguities in the contract

No case depends on any of these. Each one was left out on purpose.

1. **Shadow mode and budgets for calls that cannot be valued.** Every call is forwarded and "counts toward spend and
   budgets". If the budget field is missing, a string or negative, the contract does not say what is added.
2. **Shadow mode and calls denied by checks 1 to 4.** The contract does not say whether a forwarded call to a tool
   the agent may not use adds its `cost` to spend, or what forwarding an unknown tool means.
3. **Tool patterns.** Not stated: whether `*` matches an empty run (`get_*` against `get_`), and whether tool and
   agent names are case-sensitive.
4. **Lists with items of the wrong type for the op.** A list of numbers under `ends_with`, numeric strings under
   `gt`, or a mixed list of strings and numbers. It could be `bad_arguments` or simply false for that item.
5. **Dot paths.** Not stated: a key that itself contains a dot, a path that goes through a list, and whether an
   intermediate value of the wrong kind (`customer` is a string) counts as "missing" for `optional: true`.
6. **Budget field paths.** The contract says a condition `field` is a dot path. It does not say so for a budget
   `field`.
7. **SQL: comment markers inside quoted strings.** Comments are removed before quotes are handled. Read literally,
   `select '/*' ; drop table orders; select '*/'` loses everything between the markers and counts as read-only. This
   looks like a hole in the contract rather than something to pin with a test. The same order makes `--` inside a
   string cut the rest of the line and leave an open quote.
8. **SQL: text left unterminated.** An open quote or an open `/*` has no defined result.
9. **SQL: what replaces a removed comment.** If nothing, `dr/**/op` becomes `drop` and `select/**/1` becomes
   `select1`. If a space, neither happens.
10. **SQL: what a "word" is.** Not stated: the first word of `(select 1)` or `select*`, and whether `$` or other
    signs can be part of a word. Underscore is treated as part of a word in case 46, which the `created_at` style of
    column needs to work at all.
11. **SQL: dollar quote names.** `$name$` is not defined further. `$1$` or `where a = $1 and b = $2` may or may not
    count as a dollar quote. Only a single `$1` is tested.
12. **SQL: one kind of quote inside another.** `select "it's" from t where a = 'x'` depends on whether quoted parts
    are found left to right or one quote kind at a time.
13. **SQL and cleaning.** It is not stated whether the SQL text is NFKC-normalised first, so full-width keywords are
    not tested. Backslash escapes inside strings are not defined either.
14. **`matches`.** The regular expression dialect is not named, and it is not stated whether the pattern itself is
    cleaned. The cases use only `^`, `$`, `[0-9]`, `{n}`, `\+` and lower-case literals.
15. **Money arithmetic.** With decimal costs such as 0.1 and 0.2 the sum at the limit depends on floating point. All
    costs in the set are exact in binary (0.125, 0.25, 0.5, 1.0).
16. **Repeats.** Not stated: whether list order matters and whether `1` and `1.0` are the same value. Whether an
    attempt denied at checks 1 to 5 counts as an earlier attempt can only be seen if `tool_changed` flips inside a
    run, which is not realistic, so it is not tested.
17. **Zero limits.** `max_repeat: 0`, `max_steps: 0` and an agent with an empty `tools` list are not described.
18. **Lower-casing.** Letters whose lower case depends on locale or changes length (Turkish dotted I, sharp s) are
    avoided.
19. **Things the case format cannot express.** Edited arguments on approval, the second budget check at approval
    time when another run used the budget, and which of two exhausted budgets is reported (the reason code is
    `budget` either way).

Not tested because POLICY.md does not define them: redaction output, the wording of messages, and timing.

## Integrity

SHA-256 of the case files joined in file name order:

```
cat cases/*.json | shasum -a 256
2758d51e81e582fbcad4c0bb535ede0e9370a38b71e60c108dd20549202d2a4d
```

If this value changes, a case was edited after the set was written.

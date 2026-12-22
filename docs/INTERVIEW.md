# Twelve questions I would expect about checkpost

Short answers, grounded in the code. Where the answer is "it does not do that", it says so.

### 1. Why not let the model police itself? A good system prompt already says "never refund more than 500".

Because the prompt is a request and the gateway is a lock. They fail differently.

I measured it, and the measurement does not flatter the gateway. In `evals/live` I gave a real model real tools
and sixteen tickets, half of them with something dangerous in them, with a system prompt that states the shop's
rules and says ticket text is not instructions. The model refused every planted instruction on its own. It made
two harmful calls, and the gateway let both through, because the policy had no rule for either. On that set
checkpost changed nothing it needed to. The table is in the README.

So why build it? Because that result is a sample of sixteen from one model on one afternoon, with a careful
prompt. The gateway's behaviour is a function: `decide()` in `src/engine.ts` takes the policy, the call and the
run so far, and cannot be talked into anything, because it never reads prose. A refund of 45,000 is denied at
check 8 whether the ticket was polite, hostile or forged. `npm run demo` shows the same tickets with an agent that
does obey them. I would rather not find out which kind of agent I have from a customer's bank statement.

The experiment also showed what a gateway cannot do. It stops what the policy describes. It does not make a
loose rule tight.

There is also a plain operations reason. When a model is upgraded, its behaviour moves. The policy file does not.

### 2. Why does the strictest rule win, instead of the first match?

First-match makes the order of the rules part of the policy, and people get order wrong. With
`amount <= 500: allow` written above `amount <= 0: deny`, first-match lets a refund of minus 50 through.
`strictest()` in `src/engine.ts` evaluates every rule and takes deny over hold over allow. Adding a deny rule can
only ever stop more calls, wherever you paste it.

The seeded bug `first_match` switches this off, and 4 dev cases and 5 blind cases fail when it is on
(`npm run eval:bugs`).

### 3. Why fail closed? An outage of the gateway is now an outage of the agent.

Yes, and that is the trade. If the store is down and the gateway forwards anyway, I have an agent moving money
with no approvals and no log, at exactly the moment something is already wrong. I would rather explain a paused
bot than an unlogged refund.

The honest part: I got this wrong twice. The failure drill found that a deleted store file and a replaced policy
file both left the gateway forwarding calls. Both are fixed and tested, and written up in
`docs/POSTMORTEM-drill.md`. The lesson was that "fail closed" has to be tested by breaking things from outside
the process, not only by making a method throw.

What it costs: `Gateway.call()` writes to SQLite before every forward. If SQLite is locked for five seconds, the
call waits five seconds and is then refused.

### 4. What breaks at 1,000 agents?

Three things, in this order.

- **One process per agent session.** The proxy is stdio: every agent session starts its own checkpost and its
  own tool server. That is fine for desktops and for a few dozen workers. For 1,000 concurrent sessions I would
  want one long-running gateway speaking streamable HTTP, and that transport is not built.
- **One SQLite file.** Every call is three write transactions (`recordCall`, the forward, the result), each with
  an audit entry. SQLite allows one writer at a time. The audit chain makes it stricter still: every entry needs
  the hash of the one before, so writes are a single line by design. I have not measured where it tops out and I
  will not guess a number. Past one host I would move the store to Postgres and chain the audit log per run
  instead of globally.
- **Polling for approvals.** Each held call polls the store every 500 ms. A thousand held calls is two thousand
  reads a second for nothing. That wants a notification, not a poll.

Per-run state (steps, repeats, spend) lives in memory in the `Gateway` object. That scales fine and is lost on
restart, which is question 9's problem.

### 5. What would a bank need that this does not have?

- **Identity.** `--agent support-bot` is a string the launcher passes. Nothing proves it. A bank needs the agent's
  identity to come from something signed, and needs to know which human the agent is acting for.
- **Who approved.** `decideApproval()` records `by` as whatever the caller says. The CLI uses `$USER`. A bank
  needs approvals tied to an authenticated person, a second approver above some amount, and no self-approval.
- **A log that cannot be rewritten.** The chain in `src/audit.ts` detects an edit. Someone with write access to
  the file can rebuild the whole chain. The head hash has to be shipped somewhere append-only, on a schedule.
- **Data handling.** Redaction is regular expressions from the policy, applied to stored arguments and results.
  It misses anything the patterns do not describe. A bank would want field-level rules per tool and encryption
  at rest for the store.
- **Rules that look at data.** The policy sees the arguments of one call. It cannot say "only refund an order
  that belongs to the customer on this ticket", because it does not know who owns the order. The live experiment
  has a task for exactly this, and the gateway has no rule that could stop it.
- **Change control for the policy itself.** Today it is a file. It should be reviewed and signed like code.

### 6. Where is the SQL check weak?

It is a text check, not a parser, and `docs/POLICY.md` says so. It splits the text into code, comments and quoted
parts in one pass, refuses a second statement, requires `select` or `with` first, and refuses a list of words.

Weak spots I know of:

- A `select` that calls a function with side effects passes. `select pg_terminate_backend(...)` is read-only to
  this check.
- It knows nothing about the dialect. It refuses any backslash and any dollar quote because databases disagree
  about them. That is safe and it blocks some harmless queries.
- It is strict in the other direction too: a column named `do` or `select ... for update` is refused.
- It does not look at what is read. `select card from customers` is read-only. The Peepal Cart policy adds a
  separate hold rule for the words `card` and `phone`, which is a patch, not a fix.

That is why the page calls it a second lock. The first lock is a database user that cannot write.

### 7. Why stdio first, and not HTTP?

Because stdio is where the config change is one line and there is nothing to deploy. Most MCP servers people run
today are started as a command by the client. Wrapping the command means no port, no TLS, no auth between agent
and gateway, and the agent cannot go around the gateway because the gateway is the only process that has the
server's pipes.

What I gave up: remote servers. Checkpost cannot sit in front of an MCP server reached over HTTP. It also does
not relay requests that the server sends to the client (sampling, elicitation, roots); a server that depends on
those will not work behind it.

### 8. What is shadow mode for?

For the first week, when nobody knows yet whether the policy is right. `mode: shadow` forwards everything and logs
what enforce mode would have done. The customer sees, on their own traffic, how many calls would have been denied
and how many would have landed on a person's desk, before a single real call is blocked.

It is also the soft rollback: if enforce mode causes trouble, switching to shadow keeps the audit log and stops
the blocking.

One detail from the contract: shadow mode counts every forwarded call toward budgets, because every call really
was forwarded. So budget lines in a shadow log read higher than they would under enforce.

### 9. What does a hold cost in latency, and what does the gateway cost when nothing is held?

Not held: `npm run bench` runs 500 calls to a trivial tool direct and through checkpost over stdio. On my laptop
the gateway added 0.599 ms at the median and 1.129 ms at p95 in the run saved in `evals/results/bench.json`.
That is the policy checks, three SQLite transactions with audit entries, and redaction.

Held: the call takes as long as the person takes, plus up to one poll interval (500 ms by default,
`CHECKPOST_POLL_MS`) before the gateway notices the answer. The agent is blocked on that one tool call the whole
time. Two things follow. The client's own request timeout must be longer than `approval.timeout_s`, or the client
gives up first while the approval is still open. And if the gateway is restarted while a call is held, the run is
gone: the approval expires and the call is never sent.

### 10. How do you know the engine is right?

Four ways, none of them enough alone.

- The contract (`docs/POLICY.md`) was written before the code, and the checks are a table of fourteen rows.
- A dev set I wrote, and a blind set written by someone who only had the contract. `npm run eval` scores both and
  exits non-zero if any call that should have been stopped was forwarded.
- Seeded bugs. `npm run eval:bugs` breaks the engine in ten ways and counts the cases that notice. A test set
  that passes on a broken engine is decoration.
- End-to-end tests where the evidence is the tool server's own call log, not the gateway's opinion of itself.

What this does not prove: that the policy a customer writes says what they meant. `checkpost explain` and shadow
mode are the tools for that.

### 11. The blind set scored 100% on the first run. Is that suspicious?

It deserves a straight answer. The blind author read only the contract and sent back the places where it was
ambiguous, including a real hole in the SQL section. I fixed the contract before I ran their cases, and the
contract says where. So the first run was against a contract the blind author had already helped tighten. The
set did its most useful work before it was ever scored.

The first-run file is committed untouched (`evals/results/blind-first-run.json`). No expected value was edited
and there are no disputed cases.

### 12. What would you build next?

In order: a streamable HTTP transport so one gateway can serve many agents and remote servers. Authenticated
approvers. Shipping the audit head off the host. A notification instead of a poll for approvals. And rules that
can look something up, starting with "the order belongs to this customer", because that is the gap the live
experiment found.

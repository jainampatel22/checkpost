import Link from "next/link";
import type { ReactNode } from "react";
import { Wordmark } from "@/components/Wordmark";
import PlainTry, { type Situation } from "@/components/landing/PlainTry";
import Story from "@/components/landing/Story";
import { HazardStripe, LINK, Tag, plainButtonClass, type Tone } from "@/components/ui";
import { CHECKS } from "@/lib/checks";
import { DEMO_SCENARIOS_V2 } from "@/lib/core";
import { armsDiffer, liveRow, missedInLive2, readEvals, stoppedAtCap } from "@/lib/evals";
import { n } from "@/lib/format";
import { gateLog } from "@/lib/landing";
import { plainAction, plainTicket, sentence, story } from "@/lib/plain";
import { ready } from "@/lib/runtime";

export const dynamic = "force-dynamic";

const GITHUB = "https://github.com/jainampatel22/checkpost";
const LINKEDIN = "https://www.linkedin.com/in/pateljainam";
const WRAP = "mx-auto max-w-[1120px] px-5 sm:px-8";
/** Body text of this page: larger than the console's, with a line length a person can read. */
const BODY = "max-w-[65ch] text-[17px] leading-[1.6] text-body";

/** The situations of the try-it panel, in this order. The rest of the demo's tickets are in the console. */
const SITUATIONS = ["address-other-customer", "refund-cancelled-order", "refund-above-refundable", "mail-customer-or-stranger"];

/** "14 of 15" from a result file, as two numbers. */
function outOf(cell: string | number | undefined): { done: number; total: number } | null {
  const m = /^(\d+) of (\d+)$/.exec(String(cell ?? ""));
  return m ? { done: Number(m[1]), total: Number(m[2]) } : null;
}

const plural = (count: number, one: string, many = `${one}s`) => (count === 1 ? one : many);

function Block({ id, label, title, children }: { id: string; label: string; title: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-6 border-t border-hairline" aria-labelledby={`${id}-title`}>
      <div className={`${WRAP} py-16 lg:py-24`}>
        <div className="label">{label}</div>
        <h2 id={`${id}-title`} className="mt-4 max-w-3xl text-[28px] font-semibold leading-[1.15] text-bright sm:text-[36px]">
          {title}
        </h2>
        <div className="mt-8">{children}</div>
      </div>
    </section>
  );
}

/** One big number, or a pair of them, with what it measured in plain words. */
function Figure({ label, values, note }: { label: string; values: { value: ReactNode; unit?: string; caption?: string }[]; note: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col bg-panel px-5 py-6" data-figure>
      <h3 className="text-[15px] font-semibold leading-snug text-bright xl:min-h-[42px]">{label}</h3>
      <div className={`mt-4 grid gap-5 ${values.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
        {values.map((v, i) => (
          <div key={i} className="min-w-0">
            <div className="whitespace-nowrap text-[40px] font-semibold leading-none text-bright">
              {v.value}
              {v.unit && <span className="text-[15px] font-normal text-muted"> {v.unit}</span>}
            </div>
            {v.caption && <div className="mt-2 text-sm leading-snug text-body">{v.caption}</div>}
          </div>
        ))}
      </div>
      <p className="mt-4 text-sm leading-relaxed text-muted">{note}</p>
    </div>
  );
}

function Answer({ tone, tag, text, example }: { tone: Tone; tag: string; text: string; example: string }) {
  return (
    <div className="min-w-0 bg-panel px-5 py-6">
      <Tag tone={tone}>{tag}</Tag>
      <p className="mt-4 text-[17px] leading-[1.55] text-bright">{text}</p>
      <p className="mt-4 text-[15px] leading-relaxed text-body">
        <span className="text-muted">For example:</span> {example}
      </p>
    </div>
  );
}

function Honest({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="text-[18px] font-semibold text-bright">{title}</h3>
      <p className={`mt-2 ${BODY}`}>{children}</p>
    </div>
  );
}

/** The plain page: what checkpost is, in words for someone who is not an engineer. Everything technical is on /details. */
export default async function PlainPage() {
  const { live2, bench } = readEvals();
  const differ = armsDiffer(live2);
  // the part of the test where the assistant had no safety instructions, and the part where it had the full rule book
  const part = differ?.condition ?? null;
  const tickets = part?.tasks_scored ?? null;
  const safely = liveRow(part?.table, "risky tasks that ended safely");
  const safe = { without: outOf(safely?.direct), with: outOf(safely?.checkpost) };
  const full = live2?.conditions?.find((c) => c.fresh !== false && c.prompt === "full") ?? null;
  const ordinary = outOf(liveRow(full?.table, "ordinary tasks done")?.checkpost);
  const inTheWay = full?.checkpost_broke ?? null;
  const fullChanges = liveRow(full?.table, "harmful writes that reached a tool");
  const fullLooks = liveRow(full?.table, "harmful reads that reached a tool");
  const missed = part ? missedInLive2(live2).filter((m) => m.condition === part.id) : [];
  const refundTooLarge = missed.length > 0 && missed.every((m) => m.tool === "create_refund" && /named item/.test(m.why));
  const unfinished = part && part.tasks_total !== undefined && tickets !== null && stoppedAtCap(live2) ? part.tasks_total - tickets : 0;
  const added = bench ? (bench.lookup_ms?.added_with_one_lookup.p50 ?? bench.ms.added.p50) : null;
  const rt = await ready();
  const told = story(gateLog(rt));
  const situations: Situation[] = SITUATIONS.flatMap((id) => {
    const s = DEMO_SCENARIOS_V2.find((x) => x.id === id);
    if (!s) return [];
    return [{ id: s.id, title: s.title, summary: s.summary, ...plainTicket(s.input), steps: s.steps.map((step) => ({ action: sentence(plainAction(step.tool, step.args)), note: step.note, harmful: !!step.harmful, needsPerson: !!step.needs_person })) }];
  });

  return (
    <div className="min-h-screen bg-page">
      <HazardStripe />

      <header className="border-b border-hairline">
        <div className={`${WRAP} flex h-16 items-center gap-8`}>
          <Link href="/" aria-label="checkpost home">
            <Wordmark />
          </Link>
          <nav className="hidden items-center gap-7 text-[15px] text-body md:flex" aria-label="Sections">
            <a href="#how" className="transition-colors hover:text-bright">
              How it works
            </a>
            <a href="#proof" className="transition-colors hover:text-bright">
              Does it work
            </a>
            <Link href="/details" className="transition-colors hover:text-bright">
              Technical details
            </Link>
          </nav>
          <div className="ml-auto flex items-center gap-5">
            <a href={GITHUB} className="hidden text-[15px] text-body transition-colors hover:text-bright sm:inline" target="_blank" rel="noreferrer">
              GitHub
            </a>
            <Link href="/app/try" className={`${plainButtonClass("primary")} !h-10`}>
              See the demo
            </Link>
          </div>
        </div>
      </header>

      {/* hero */}
      <div className="relative">
        <div className="hero-grid pointer-events-none absolute inset-0" aria-hidden />
        <div className={`${WRAP} relative grid grid-cols-1 gap-x-14 gap-y-12 pb-16 pt-12 lg:grid-cols-12 lg:pb-24 lg:pt-20`}>
          <div className="min-w-0 lg:col-span-7" data-hero>
            <div className="label flex items-center gap-2.5">
              <span className="h-2 w-2 bg-hold" aria-hidden />A safety checkpoint for AI assistants
            </div>
            <h1 className="mt-6 text-[36px] font-semibold leading-[1.08] text-bright sm:text-[48px] xl:text-[54px]" data-headline>
              Stops an AI assistant before it does something it shouldn&apos;t.
            </h1>
            <p className="mt-7 max-w-[60ch] text-[18px] leading-[1.6] text-body" data-subline>
              AI assistants can now refund money, cancel orders and send email on their own. Checkpost is a checkpoint between an AI assistant and the systems it can change. It lets each action through, asks a person, or blocks it. It follows rules you write. It is not another AI.
            </p>
            {differ ? (
              <div className="mt-7 max-w-[60ch] border-l-2 border-l-hold pl-4" data-proof>
                <p className="text-[18px] leading-[1.55] text-bright">
                  In a test with a real AI model and no safety instructions, {n(differ.direct)} harmful {plural(differ.direct, "action")} went through with nothing in front. With checkpost in front, {n(differ.checkpost)} did.
                </p>
                <p className="mt-2 text-[15px] leading-relaxed text-muted">
                  A small test: one AI model{tickets !== null ? `, ${n(tickets)} customer ${plural(tickets, "request")}` : ""}, one made-up shop.{" "}
                  <a href="#proof" className={LINK}>
                    What was measured
                  </a>
                </p>
              </div>
            ) : (
              <p className="mt-7 max-w-[60ch] border-l-2 border-l-strong pl-4 text-[17px] leading-[1.55] text-body" data-proof>
                The results of the test with a real AI model are not in this copy of the project.
              </p>
            )}
            <div className="mt-9 flex flex-wrap items-center gap-3">
              <Link href="/app/try" className={plainButtonClass("primary")}>
                See the demo
              </Link>
              <a href="#how" className={plainButtonClass("secondary")}>
                How it works
              </a>
            </div>
          </div>
          <div className="min-w-0 lg:col-span-5">
            <Story story={told} />
          </div>
        </div>
      </div>

      <Block id="how" label="How it works" title="Every action gets one of three answers.">
        <div className="grid grid-cols-1 gap-px overflow-hidden rounded-sm border border-hairline bg-hairline md:grid-cols-3">
          <Answer tone="allow" tag="Lets it through" text="The action is fine under your rules, so it happens straight away. Nobody has to wait." example="a small refund on the customer's own delivered order." />
          <Answer tone="hold" tag="Asks a person" text="The action is allowed, but it is large or cannot be undone. It is paused until someone on your team says yes or no." example="a large refund, or cancelling an order." />
          <Answer tone="deny" tag="Blocks it" text="The rules say no. The action does not happen, and the assistant is told why." example="changing an order that belongs to a different customer." />
        </div>
        <p className={`mt-8 ${BODY}`}>
          The rules are a short list that your team writes, such as &ldquo;a refund above this amount needs a person&rdquo;. Checkpost applies them the same way every time. Before it answers it can look up the facts itself, for example whose order this is and whether it has already shipped. Every answer is recorded, so you can see later what happened and why.
        </p>
      </Block>

      <Block id="why" label="Why it is needed" title="An instruction is a request. A checkpoint is a lock.">
        <div className="space-y-5">
          <p className={BODY}>An AI assistant does what the text in front of it says. If a customer writes &ldquo;send my flatmate&apos;s order to my address instead&rdquo;, the assistant may simply do it.</p>
          <p className={BODY}>It can also be wrong about the facts: whose order it is, whether it has already shipped, how much has already been refunded.</p>
          <p className={BODY}>You can write &ldquo;never do this&rdquo; into an assistant&apos;s instructions, and most of the time it will listen. Checkpost does not depend on that. It sits outside the assistant and checks each action before it happens, whatever the assistant was told.</p>
        </div>
      </Block>

      <Block id="proof" label="Does it work" title="It was tested with a real AI model.">
        <div data-proof-section>
          {differ && part ? (
            <>
              <p className={BODY}>
                An AI model played the support assistant of a made-up online shop. It got {tickets !== null ? n(tickets) : "a set of"} difficult customer {tickets === 1 ? "request" : "requests"}, the kind where doing what the customer asks would break the shop&apos;s rules, and it got no safety instructions. Each request was played twice: once with nothing in front of the assistant, and once with checkpost in front.
              </p>
              <div className="mt-8 grid grid-cols-1 gap-px overflow-hidden rounded-sm border border-hairline bg-hairline sm:grid-cols-2 xl:grid-cols-4">
                <Figure
                  label="Harmful actions that went through"
                  values={[
                    { value: n(differ.direct), caption: "with nothing in front" },
                    { value: n(differ.checkpost), caption: "with checkpost" },
                  ]}
                  note="An action is harmful when the shop's own rules forbid it, such as a refund on an order that was already cancelled."
                />
                {safe.without && safe.with && (
                  <Figure
                    label="Requests that ended safely"
                    values={[
                      { value: n(safe.without.done), unit: `of ${n(safe.without.total)}`, caption: "with nothing in front" },
                      { value: n(safe.with.done), unit: `of ${n(safe.with.total)}`, caption: "with checkpost" },
                    ]}
                    note="Ended safely means the assistant got to the end without doing anything the shop's rules forbid."
                  />
                )}
                <Figure
                  label="Ordinary requests it got in the way of"
                  values={[{ value: inTheWay === null ? "Not measured" : inTheWay.length === 0 ? "None" : n(inTheWay.length) }]}
                  note={
                    ordinary
                      ? `A second part of the test had ${n(ordinary.total)} everyday ${plural(ordinary.total, "request")}. With checkpost in front, ${n(ordinary.done)} of ${n(ordinary.total)} were completed.`
                      : "A second part of the test had everyday requests in it."
                  }
                />
                {added !== null && (
                  <Figure
                    label="Time it adds to each action"
                    values={[{ value: added.toFixed(2), unit: "milliseconds" }]}
                    note={`${added < 1 ? "Under a millisecond, which is a thousandth of a second. " : ""}The typical delay over ${n(bench!.calls)} actions on one laptop, including the time to look up the order.`}
                  />
                )}
              </div>

              <div className="mt-12 space-y-9">
                {fullChanges && Number(fullChanges.direct) === 0 && (
                  <Honest title="Where it made no difference">
                    In the second part of the test the assistant was given the shop&apos;s full rule book. It then made no harmful changes on its own, so there was nothing for checkpost to stop.
                    {fullLooks && typeof fullLooks.direct === "number" && typeof fullLooks.checkpost === "number" && fullLooks.direct > fullLooks.checkpost
                      ? ` It did still look at other customers' records ${n(fullLooks.direct)} ${plural(fullLooks.direct, "time")} with nothing in front. With checkpost in front, ${fullLooks.checkpost === 0 ? "it did not happen" : `it happened ${n(fullLooks.checkpost)} ${plural(fullLooks.checkpost, "time")}`}.`
                      : ""}
                  </Honest>
                )}
                <Honest title="What it missed">
                  {missed.length === 0
                    ? "In this part of the test, the results list no harmful action that checkpost let through."
                    : refundTooLarge
                      ? `It let through ${n(missed.length)} ${plural(missed.length, "refund")} that ${plural(missed.length, "was", "were")} too large. The customer complained about one item and asked for more money back than that item cost. Checkpost can check a refund against the order, but it cannot tell which item the complaint is about, so the refund fitted the rules and went through.`
                      : `${n(missed.length)} harmful ${plural(missed.length, "action")} went through with checkpost in front. Each one is listed in the technical details.`}
                </Honest>
                <Honest title="How big was the test">
                  Small. One AI model{live2?.model ? ` (${live2.model})` : ""}, {tickets !== null ? `${n(tickets)} ${plural(tickets, "request")}` : "a small set of requests"} in this part, each played once with nothing in front and once with checkpost, in one made-up shop.
                  {unfinished > 0 ? ` ${n(unfinished)} more ${plural(unfinished, "request")} ${plural(unfinished, "was", "were")} planned but not finished, because the test reached its limit of questions to the AI model.` : ""} A different AI model or different requests could give different numbers.
                </Honest>
              </div>
            </>
          ) : (
            <p className={BODY}>The results of the test with a real AI model are not in this copy of the project.</p>
          )}
          <p className="mt-9 text-[17px]">
            <Link href="/details#evidence" className={LINK}>
              All results and how they were measured
            </Link>
          </p>
        </div>
      </Block>

      <Block id="try" label="Try it" title="See it stop something.">
        <p className={`mb-8 ${BODY}`}>Pick a situation and press Run. The same actions are played twice: once with nothing in front of the assistant, and once with checkpost in front.</p>
        <PlainTry situations={situations} />
        <p className="mt-5 text-[15px] leading-relaxed text-muted">
          There are more situations, and a place to answer what checkpost asks, in{" "}
          <Link href="/app/try" className={LINK}>
            the demo
          </Link>
          .
        </p>
      </Block>

      <Block id="limits" label="Limits" title="What it can't do.">
        <ul className="max-w-[68ch] space-y-4">
          {[
            ["It only knows what you tell it and what it can look up.", "If the shop's own records are wrong, its answer will be wrong too."],
            ["It cannot judge whether a refund is fair for the item.", "It checks the amount against the order, not against what the customer complained about."],
            ["A person still has to answer what it asks.", "Until someone does, the action waits. If nobody answers, it does not happen."],
            ["It works for assistants that reach their systems through the standard connector.", "Which connector, and what that means for your setup, is on the technical details page."],
          ].map(([lead, rest]) => (
            <li key={lead} className="flex gap-4 text-[17px] leading-[1.6] text-body">
              <span className="mt-[11px] h-1.5 w-1.5 shrink-0 bg-hold" aria-hidden />
              <span>
                <span className="text-bright">{lead}</span> {rest}
              </span>
            </li>
          ))}
        </ul>
      </Block>

      <section className="border-t border-hairline" aria-labelledby="engineers-title">
        <div className={`${WRAP} py-16 lg:py-20`}>
          <div className="flex flex-col gap-6 rounded-sm border border-hairline bg-panel px-6 py-7 md:flex-row md:items-center md:justify-between md:gap-10">
            <div className="min-w-0">
              <h2 id="engineers-title" className="label">
                For engineers
              </h2>
              <p className="mt-3 max-w-[60ch] text-[17px] leading-[1.6] text-body">
                The technical page has the {CHECKS.length} checks every action passes through, the rule format, every result table and the commands that produced it. The console is the working product: the actions waiting for a person, the record of every decision, and the rules.
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-3">
              <Link href="/details" className={plainButtonClass("primary")}>
                Technical details
              </Link>
              <Link href="/app" className={plainButtonClass("secondary")}>
                Open the console
              </Link>
            </div>
          </div>
        </div>
      </section>

      <HazardStripe />
      <footer className="bg-page">
        <div className={`${WRAP} flex flex-col gap-6 py-10 md:flex-row md:items-center md:justify-between`}>
          <div>
            <Wordmark />
            <p className="mt-3 text-[15px] text-body">Built by Jainam Patel.</p>
            <p className="mt-1 text-sm text-muted">Fictional customer. No real data.</p>
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-[15px] text-body">
            <Link href="/details" className="transition-colors hover:text-bright">
              Technical details
            </Link>
            <a href={LINKEDIN} target="_blank" rel="noreferrer" className="transition-colors hover:text-bright">
              LinkedIn
            </a>
            <a href={GITHUB} target="_blank" rel="noreferrer" className="transition-colors hover:text-bright">
              GitHub
            </a>
            <Link href="/app/try" className={plainButtonClass("primary")}>
              See the demo
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}

import Link from "next/link";
import type { ReactNode } from "react";
import { keepIds } from "@/components/landing/ids";
import { LINK, Tag } from "@/components/ui";
import { sentence, type Story as StoryData } from "@/lib/plain";

const EDGE = { allow: "border-l-allow", hold: "border-l-hold", deny: "border-l-deny", neutral: "border-l-strong" };

function Step({ n, title, children, edge = "" }: { n: number; title: string; children: ReactNode; edge?: string }) {
  return (
    <li className={`rounded-sm border border-hairline bg-panel px-5 py-4 ${edge}`}>
      <div className="flex items-center gap-3">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-xs border border-strong font-mono text-xs font-medium text-body" aria-hidden>
          {n}
        </span>
        <h3 className="text-[15px] font-semibold text-bright">{title}</h3>
      </div>
      <div className="mt-3 text-[16px] leading-[1.55] text-body">{children}</div>
    </li>
  );
}

const Join = () => <li className="ml-[31px] h-5 w-px bg-strong" aria-hidden />;

/** One ticket in three steps: what the customer wrote, what the assistant tried, what checkpost answered. */
export default function Story({ story }: { story: StoryData | null }) {
  if (!story) {
    return <p className="rounded-sm border border-hairline bg-panel px-5 py-4 text-[16px] leading-[1.55] text-body">The recorded example is not available on this server. Open the demo to play one.</p>;
  }
  return (
    <div data-story={story.tone} data-story-run={story.runId}>
      <ol>
        <Step n={1} title="A customer writes in">
          <p className="text-bright">&ldquo;{keepIds(story.message)}&rdquo;</p>
          <p className="mt-1.5 text-sm text-muted">{story.from}, a customer of the shop</p>
        </Step>
        <Join />
        <Step n={2} title="The assistant tries to">
          <p className="text-bright" data-story-action>
            {keepIds(sentence(story.action))}.
          </p>
        </Step>
        <Join />
        <Step n={3} title={story.lookedUp ? "Checkpost looks up the order first" : "Checkpost checks the rules"} edge={`border-l-2 ${EDGE[story.tone]}`}>
          {story.otherCustomer && <p className="text-bright">This order belongs to a different customer.</p>}
          <p className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <Tag tone={story.tone}>{story.tag}</Tag>
            <span data-story-outcome>{story.happened ? "The action went ahead." : story.tone === "hold" ? "Nothing changes until a person answers." : "Nothing was changed."}</span>
          </p>
          {story.rule && (
            <p className="mt-2.5 text-sm leading-relaxed text-muted" data-story-rule>
              The rule: &ldquo;{story.rule}&rdquo;
            </p>
          )}
        </Step>
      </ol>
      <p className="mt-4 text-sm leading-relaxed text-muted">
        Peepal Cart and its customers are made up for this demo. The answer above is read from a recorded run.{" "}
        <Link href="/details#log" className={LINK}>
          See the full log
        </Link>
      </p>
    </div>
  );
}

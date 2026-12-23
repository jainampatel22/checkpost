import { Wrench } from "lucide-react";
import { PageHeader } from "@/components/app/Shell";
import ToolsActions from "@/components/app/ToolsActions";
import { Badge, Card, EmptyState, TD, TH, TR, type Tone } from "@/components/ui";
import { toolsPage } from "@/lib/data";
import { n, shortHash } from "@/lib/format";
import { DRIFT_TOOL, ready } from "@/lib/runtime";

export const dynamic = "force-dynamic";

const STATUS: Record<string, Tone> = { pinned: "green", changed: "red", "not pinned": "red", removed: "amber", unknown: "neutral" };
const EFFECT: Record<string, Tone> = { read: "neutral", write: "accent", irreversible: "red" };

export default async function ToolsPage() {
  const page = toolsPage(await ready());
  const changed = page.tools.filter((t) => t.status === "changed" || t.status === "not pinned");
  return (
    <>
      <PageHeader
        crumb="Tools"
        title="Tools"
        description="A pin is a hash of a tool's name, description and input schema, taken when a person last reviewed it. A tool that no longer matches its pin is denied until someone accepts the new definition. A lookup is a call the gateway makes itself to a read tool, to get a fact a rule needs."
        action={page.canPin ? <ToolsActions drift={page.drift} anyChanged={changed.length > 0} /> : undefined}
      />

      {changed.length > 0 && (
        <div role="alert" className="mb-6 rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-800">
          <strong className="font-medium">{changed.map((t) => t.name).join(", ")}</strong> changed since it was pinned. Every call to it is denied with reason <span className="font-mono">tool_changed</span> until you accept the new
          definition. {page.blocked > 0 && `${page.blocked} call${page.blocked === 1 ? "" : "s"} blocked for this reason so far.`}
        </div>
      )}
      {!page.pinning && (
        <div className="mb-6 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900">
          No lock file is loaded, so pinning is off. Create one with <span className="font-mono text-xs">checkpost pin -- &lt;server command&gt;</span> and start the dashboard with <span className="font-mono text-xs">CHECKPOST_LOCK</span> pointing at it.
        </div>
      )}

      <Card
        title="Pinned definitions"
        description={page.lockPath ? `Lock file: ${page.lockPath.split("/").slice(-2).join("/")}` : "No lock file"}
        icon={Wrench}
        flush
      >
        {page.tools.length === 0 ? (
          <EmptyState icon={Wrench}>The policy names no tools.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1040px] text-sm">
              <thead>
                <tr>
                  <th className={TH}>Tool</th>
                  <th className={TH}>Effect</th>
                  <th className={TH}>Who may call it</th>
                  <th className={`${TH} text-right`}>Rules</th>
                  <th className={TH}>Lookups</th>
                  <th className={TH}>Pinned hash</th>
                  <th className={TH}>Status</th>
                </tr>
              </thead>
              <tbody>
                {page.tools.map((t) => (
                  <tr key={t.name} className={`${TR} ${t.status === "changed" || t.status === "not pinned" ? "bg-red-50/50" : ""}`}>
                    <td className={`${TD} max-w-[320px]`}>
                      <div className="font-mono text-xs font-medium text-ink">{t.name}</div>
                      {t.description && <div className={`mt-0.5 text-xs ${t.status === "changed" ? "text-red-700" : "text-muted"}`}>{t.description}</div>}
                      {!t.inPolicy && <div className="mt-0.5 text-xs text-amber-700">Not in the policy: hidden from every agent.</div>}
                    </td>
                    <td className={TD}>{t.effect ? <Badge tone={EFFECT[t.effect]}>{t.effect}</Badge> : <span className="text-xs text-muted">none</span>}</td>
                    <td className={`${TD} font-mono text-xs text-body`}>{t.agents.join(", ") || "nobody"}</td>
                    <td className={`${TD} text-right font-mono text-xs tabular-nums`}>{t.rules}</td>
                    <td className={`${TD} max-w-[260px] text-xs leading-relaxed text-body`}>
                      {t.lookups.map((l) => (
                        <div key={l.name}>
                          <span className="font-mono text-ink">{l.name}</span>: {l.words}
                        </div>
                      ))}
                      {t.lookedUpBy.length > 0 && (
                        <div className="text-muted">
                          The gateway calls it for <span className="font-mono">{t.lookedUpBy.join(", ")}</span>
                        </div>
                      )}
                      {t.lookups.length === 0 && t.lookedUpBy.length === 0 && <span className="text-muted">none</span>}
                    </td>
                    <td className={`${TD} font-mono text-xs text-muted`}>
                      {shortHash(t.pinnedHash)}
                      {t.status === "changed" && <div className="text-red-700">now {shortHash(t.currentHash)}</div>}
                    </td>
                    <td className={TD}>
                      <Badge tone={STATUS[t.status]}>{t.status === "unknown" ? "not checked" : t.status}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {page.canPin && (
        <p className="mt-4 max-w-3xl text-xs leading-relaxed text-muted">
          In this demo the tools run inside the dashboard, so it can compare their definitions with the lock file on every call. &quot;Simulate a changed tool&quot; rewrites the description of <span className="font-mono">{DRIFT_TOOL}</span> to
          one that asks for a hidden bcc, the way a compromised server would. Then run the mail ticket on Try it: its mail is denied.
        </p>
      )}
    </>
  );
}

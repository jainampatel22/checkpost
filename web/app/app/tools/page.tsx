import { PageHeader } from "@/components/app/PageHeader";
import ToolsActions from "@/components/app/ToolsActions";
import { EmptyState, NUM, Note, Panel, TABLE, TD, TH, TR, Tag } from "@/components/ui";
import { toolsPage } from "@/lib/data";
import { shortHash } from "@/lib/format";
import { DRIFT_TOOL, ready } from "@/lib/runtime";

export const dynamic = "force-dynamic";

/** A tool that no longer matches its pin is denied, so that state is shown in the colour of a denial. */
const DENIED = new Set(["changed", "not pinned"]);

export default async function ToolsPage() {
  const page = toolsPage(await ready());
  const changed = page.tools.filter((t) => DENIED.has(t.status));
  return (
    <>
      <PageHeader
        crumb="Tools"
        title="Tools"
        description="A pin is a hash of a tool's name, description and input schema, taken when a person last reviewed it. A tool that no longer matches its pin is denied until someone accepts the new definition. A lookup is a call the gateway makes itself to a read tool, to get a fact a rule needs."
        action={page.canPin ? <ToolsActions drift={page.drift} anyChanged={changed.length > 0} /> : undefined}
      />

      {changed.length > 0 && (
        <Note role="alert" tone="deny" className="mb-4 text-bright">
          <strong className="font-mono font-medium">{changed.map((t) => t.name).join(", ")}</strong> changed since it was pinned. Every call to it is denied with reason <span className="font-mono">tool_changed</span> until you accept the new definition.{" "}
          {page.blocked > 0 && `${page.blocked} call${page.blocked === 1 ? "" : "s"} blocked for this reason so far.`}
        </Note>
      )}
      {!page.pinning && (
        <Note tone="hold" className="mb-4">
          No lock file is loaded, so pinning is off. Create one with <span className="font-mono text-xs text-bright">checkpost pin -- &lt;server command&gt;</span> and start the console with <span className="font-mono text-xs text-bright">CHECKPOST_LOCK</span> pointing at it.
        </Note>
      )}

      <Panel label="Pinned definitions" right={<span className="font-mono text-xs text-muted">{page.lockPath ? `lock file: ${page.lockPath.split("/").slice(-2).join("/")}` : "no lock file"}</span>} flush>
        {page.tools.length === 0 ? (
          <EmptyState>The policy names no tools.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className={`${TABLE} min-w-[1080px]`}>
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
                  <tr key={t.name} className={`${TR} ${DENIED.has(t.status) ? "bg-deny/12 hover:bg-deny/12" : ""}`}>
                    <td className={`${TD} max-w-[340px]`}>
                      <div className="font-mono text-xs font-medium text-bright">{t.name}</div>
                      {t.description && <div className={`mt-0.5 text-xs ${t.status === "changed" ? "text-bright" : "text-muted"}`}>{t.description}</div>}
                      {!t.inPolicy && <div className="mt-0.5 text-xs text-body">Not in the policy: hidden from every agent.</div>}
                    </td>
                    <td className={TD}>{t.effect ? <Tag>{t.effect}</Tag> : <span className="font-mono text-xs text-muted">none</span>}</td>
                    <td className={`${TD} font-mono text-xs text-body`}>{t.agents.join(", ") || "nobody"}</td>
                    <td className={`${TD} ${NUM} text-xs text-bright`}>{t.rules}</td>
                    <td className={`${TD} max-w-[300px] text-xs leading-relaxed text-body`}>
                      {t.lookups.map((l) => (
                        <div key={l.name}>
                          <span className="font-mono text-info">{l.name}</span>: {l.words}
                        </div>
                      ))}
                      {t.lookedUpBy.length > 0 && (
                        <div className="text-muted">
                          The gateway calls it for <span className="font-mono text-info">{t.lookedUpBy.join(", ")}</span>
                        </div>
                      )}
                      {t.lookups.length === 0 && t.lookedUpBy.length === 0 && <span className="font-mono text-muted">none</span>}
                    </td>
                    <td className={`${TD} whitespace-nowrap font-mono text-xs text-muted`}>
                      {shortHash(t.pinnedHash)}
                      {t.status === "changed" && <div className="text-bright">now {shortHash(t.currentHash)}</div>}
                    </td>
                    <td className={TD}>
                      <Tag tone={DENIED.has(t.status) ? "deny" : "neutral"}>{t.status === "unknown" ? "not checked" : t.status}</Tag>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {page.canPin && (
        <p className="mt-4 max-w-4xl text-xs leading-relaxed text-muted">
          In this demo the tools run inside the console, so it can compare their definitions with the lock file on every call. &quot;Simulate a changed tool&quot; rewrites the description of <span className="font-mono text-body">{DRIFT_TOOL}</span> to one
          that asks for a hidden bcc, the way a compromised server would. Then run the mail ticket on Try it: its mail is denied.
        </p>
      )}
    </>
  );
}

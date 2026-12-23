import Link from "next/link";
import type { ReactNode } from "react";

/** Breadcrumb, title, one line about the page. Compact: the data starts right under it. */
export function PageHeader({ crumb, title, description, action }: { crumb: string; title: string; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <div className="label flex items-center gap-2">
          <Link href="/app" className="hover:text-bright">
            Console
          </Link>
          <span aria-hidden className="text-faint">
            /
          </span>
          <span className="text-body">{crumb}</span>
        </div>
        <h1 className="mt-1.5 text-[22px] font-semibold leading-7 text-bright">{title}</h1>
        {description && <p className="mt-1 max-w-4xl text-[13px] leading-relaxed text-body">{description}</p>}
      </div>
      {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}

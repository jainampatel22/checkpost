import type { ReactNode } from "react";

/** A sentence with its order and customer numbers, such as PC-7007, kept on one line each. */
export function keepIds(text: string): ReactNode[] {
  return text.split(/([A-Z]{1,4}-\d+)/).map((part, i) =>
    i % 2 ? (
      <span key={i} className="whitespace-nowrap">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

// Formatting only. Safe to import from client components.
const number = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });

export const n = (value: number) => number.format(value);
export const pct = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(part === whole ? 0 : 1)}%` : "0%");
export const shortHash = (hash: string | null | undefined) => (hash ? `${hash.slice(0, 10)}...` : "none");

/** A fixed, locale-free clock time so the server and the browser print the same text. */
export function clock(iso: string | null | undefined): string {
  if (!iso) return "";
  return `${iso.slice(11, 19)} UTC`;
}

export function countdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  return `${m}:${String(seconds % 60).padStart(2, "0")}`;
}

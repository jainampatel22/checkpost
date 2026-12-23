/** A barrier arm on its post, in hold yellow, and the name in mono. */
export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2.5 whitespace-nowrap font-mono text-[15px] font-medium text-bright ${className}`}>
      <svg width="26" height="16" viewBox="0 0 26 16" aria-hidden className="shrink-0 text-hold">
        <rect x="1" y="1" width="4" height="15" fill="currentColor" />
        <path d="M5 3h5L7 8H5zM13 3h5l-3 5h-5zM21 3h4v5h-7z" fill="currentColor" />
      </svg>
      checkpost
    </span>
  );
}

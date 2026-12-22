export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 whitespace-nowrap text-[17px] font-medium tracking-[-0.03em] text-ink ${className}`}>
      <span className="relative inline-flex h-[18px] w-[26px]" aria-hidden>
        <span className="absolute left-0 top-0 h-[18px] w-[18px] rounded-full bg-rose" />
        <span className="absolute left-[8px] top-0 h-[18px] w-[18px] rounded-full bg-teal/85 ring-2 ring-white/60" />
      </span>
      checkpost
    </span>
  );
}

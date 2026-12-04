import { cn } from "@/lib/utils";

// The mark and the name, wherever the product names itself: the sidebar,
// the phone bar, the sign-in pages.

export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={cn("size-5 shrink-0", className)}
    >
      <rect width="24" height="24" rx="6" className="fill-primary" />
      {/* Two people in touch: one arc reaching the other. */}
      <circle cx="8.5" cy="9.5" r="2.4" className="fill-primary-foreground" />
      <circle cx="15.5" cy="14.5" r="2.4" className="fill-primary-foreground/70" />
      <path
        d="M8.5 13.2c0 2.6 1.9 4.3 4.4 4.3M15.5 10.8c0-2.6-1.9-4.3-4.4-4.3"
        className="stroke-primary-foreground"
        strokeWidth="1.5"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}

export function Brand({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-sm font-semibold tracking-tight", className)}>
      <BrandMark />
      Rolo
    </span>
  );
}

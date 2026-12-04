import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

// The top of every page (SPEC §12): what this page is, in one line, a
// count where one helps, and the page's own actions. One component so
// that every page starts the same way — a newcomer learns the shape once.

export function PageHeader({
  title,
  meta,
  description,
  actions,
  className,
}: {
  /** The page's name. Rendered as the one `h1`. */
  title: ReactNode;
  /** A count or status beside the title: "25", "3 due · 2 upcoming". */
  meta?: ReactNode;
  /** One plain sentence on what the page is for. Hidden on phones. */
  description?: ReactNode;
  /** Buttons and links, right-aligned; they wrap under the title on a phone. */
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-5 py-3",
        className
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <h1 className="text-[15px] font-semibold tracking-tight">{title}</h1>
          {meta ? (
            <span className="text-xs text-muted-foreground">{meta}</span>
          ) : null}
        </div>
        {description ? (
          <p className="mt-0.5 hidden max-w-2xl text-xs text-muted-foreground sm:block">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex max-w-full items-center gap-2">{actions}</div>
      ) : null}
    </header>
  );
}

/** A section title inside a page: "Reminders", "Upcoming". */
export function SectionTitle({
  children,
  aside,
  className,
}: {
  children: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <h2
      className={cn(
        "flex items-baseline justify-between gap-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground",
        className
      )}
    >
      <span>{children}</span>
      {aside ? (
        <span className="font-normal normal-case tracking-normal">{aside}</span>
      ) : null}
    </h2>
  );
}

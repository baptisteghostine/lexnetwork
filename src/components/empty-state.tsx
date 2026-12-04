import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

// What a page shows when it has nothing to show (SPEC §12): what would be
// here, and the one thing to do about it. An empty page is the first
// thing a new account sees on every screen, so it has to explain itself.

export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  compact = false,
  className,
}: {
  icon?: LucideIcon;
  title: ReactNode;
  /** One or two sentences: what belongs here and how it gets here. */
  children?: ReactNode;
  /** A button or link — the next step. */
  action?: ReactNode;
  /** Inside a section rather than filling a page. */
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center rounded-lg border border-dashed border-border text-center",
        compact ? "px-4 py-6" : "px-6 py-12",
        className
      )}
    >
      {Icon ? (
        <span
          className={cn(
            "mb-3 flex items-center justify-center rounded-full bg-accent text-primary",
            compact ? "size-8 [&_svg]:size-4" : "size-10 [&_svg]:size-5"
          )}
        >
          <Icon />
        </span>
      ) : null}
      <p className="text-[13px] font-medium">{title}</p>
      {children ? (
        <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
          {children}
        </p>
      ) : null}
      {action ? <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{action}</div> : null}
    </div>
  );
}

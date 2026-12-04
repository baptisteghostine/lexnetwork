"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, Check, Repeat } from "lucide-react";

import { ContactAvatar } from "@/components/contact-avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DAY_MS } from "@/lib/cadence/engine";
import type { DueReminder } from "@/server/today-data";
import {
  completeReminderAction,
  snoozeReminderAction,
} from "@/server/reminders";
import { cn } from "@/lib/utils";
import { useFormatDate } from "@/components/timezone-context";

export function TodayReminders({
  items,
  now,
}: {
  items: DueReminder[];
  now: number;
}) {
  const router = useRouter();
  const fmt = useFormatDate();
  const [pending, startTransition] = useTransition();
  const run = (fn: () => Promise<unknown>) =>
    startTransition(async () => {
      await fn();
      router.refresh();
    });

  return (
    <ol className="space-y-1">
      {items.map((r) => {
        const overdueDays = Math.floor((now - r.dueAt) / DAY_MS);
        return (
          <li
            key={r.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border/60 px-3 py-2 md:flex-nowrap"
          >
            <Bell className="size-3.5 shrink-0 text-primary" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-[13px] font-medium md:truncate">
                {r.title}
                {r.isRecurring ? (
                  <Repeat className="size-3 shrink-0 text-muted-foreground" />
                ) : null}
              </span>
              {r.contactId && r.contactName ? (
                <Link
                  href={`/contacts/${r.contactId}`}
                  className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <ContactAvatar
                    contactId={r.contactId}
                    name={r.contactName}
                    hasPhoto={r.contactHasPhoto}
                    size="sm"
                  />
                  {r.contactName}
                </Link>
              ) : null}
            </span>
            <span className="flex basis-full items-center justify-end gap-1 md:basis-auto md:gap-3">
              <span
                className={cn(
                  "text-xs tabular-nums",
                  overdueDays > 0
                    ? "font-medium text-overdue"
                    : "text-muted-foreground"
                )}
              >
                {overdueDays > 0
                  ? `${overdueDays}d overdue`
                  : r.dueAt > now
                    ? `today · ${fmt(r.dueAt, { hour: "numeric", minute: "2-digit" })}`
                    : "today"}
              </span>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Complete reminder"
                disabled={pending}
                className="size-7 p-0 text-muted-foreground hover:text-success"
                onClick={() => run(() => completeReminderAction(r.id))}
              >
                <Check className="size-4" />
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                    className="h-7 px-2 text-xs text-muted-foreground"
                  >
                    Snooze
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {(
                    [
                      ["Tomorrow", 1],
                      ["In 3 days", 3],
                      ["Next week", 7],
                    ] as const
                  ).map(([label, days]) => (
                    <DropdownMenuItem
                      key={days}
                      onSelect={() =>
                        run(() =>
                          snoozeReminderAction(r.id, { days })
                        )
                      }
                    >
                      {label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

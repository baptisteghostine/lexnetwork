"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarClock, Check, HeartHandshake, Mail, PartyPopper, Star } from "lucide-react";

import { ContactAvatar } from "@/components/contact-avatar";
import { DraftDialog } from "@/components/draft-dialog";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { snoozeContactAction, snoozeAllAction } from "@/server/cadence";
import { createNoteAction, logInteractionAction } from "@/server/notes";
import { cn } from "@/lib/utils";

export type DueItem = {
  contactId: number;
  displayName: string;
  company: string | null;
  title: string | null;
  starred: boolean;
  hasPhoto: boolean;
  daysOverdue: number;
  primaryEmail: string | null;
};

type Mode =
  | { kind: "idle" }
  | { kind: "snooze"; contactId: number }
  | { kind: "log"; contactId: number };

const SNOOZES = [
  ["1d", "Until tomorrow"],
  ["3d", "For 3 days"],
  ["1w", "For a week"],
  ["1m", "For a month"],
] as const;

export function TodayQueue({
  items,
  aiEnabled = false,
  anyoneOnACadence = true,
}: {
  items: DueItem[];
  aiEnabled?: boolean;
  /** False while nobody has a keep-in-touch rhythm: the empty queue then explains itself. */
  anyoneOnACadence?: boolean;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState(0);
  const [mode, setMode] = useState<Mode>({ kind: "idle" });
  const [logTitle, setLogTitle] = useState("");
  const [pending, startTransition] = useTransition();
  const listRef = useRef<HTMLOListElement>(null);
  const logInputRef = useRef<HTMLInputElement>(null);

  const current = items[Math.min(selected, items.length - 1)];

  const dispatch = (fn: () => Promise<unknown>) =>
    startTransition(async () => {
      await fn();
      setMode({ kind: "idle" });
      setLogTitle("");
      router.refresh();
    });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const inField =
        target.tagName === "INPUT" || target.tagName === "TEXTAREA";

      if (mode.kind === "snooze") {
        // A focused input (command palette, search) owns its keystrokes —
        // typing "marketing" must not snooze the selected contact a month.
        if (inField || e.metaKey || e.ctrlKey || e.altKey) return;
        const presets: Record<string, "1d" | "3d" | "1w" | "1m"> = {
          "1": "1d",
          "3": "3d",
          "7": "1w",
          m: "1m",
        };
        if (presets[e.key]) {
          e.preventDefault();
          dispatch(() => snoozeContactAction(mode.contactId, presets[e.key]));
        } else if (e.key === "Escape") {
          setMode({ kind: "idle" });
        }
        return;
      }
      if (mode.kind === "log") {
        if (e.key === "Escape") setMode({ kind: "idle" });
        return; // Enter handled by the inline form
      }
      if (inField || !current) return;

      switch (e.key) {
        case "j":
        case "ArrowDown":
          e.preventDefault();
          setSelected((s) => Math.min(s + 1, items.length - 1));
          break;
        case "k":
        case "ArrowUp":
          e.preventDefault();
          setSelected((s) => Math.max(s - 1, 0));
          break;
        case "Enter":
          router.push(`/contacts/${current.contactId}`);
          break;
        case "l":
          e.preventDefault();
          setMode({ kind: "log", contactId: current.contactId });
          requestAnimationFrame(() => logInputRef.current?.focus());
          break;
        case "s":
          e.preventDefault();
          setMode({ kind: "snooze", contactId: current.contactId });
          break;
        case "n":
          e.preventDefault();
          startTransition(async () => {
            await createNoteAction(current.contactId);
            router.push(`/contacts/${current.contactId}`);
          });
          break;
        case "o":
          if (current.primaryEmail) {
            window.open(
              `https://mail.google.com/mail/?view=cm&to=${encodeURIComponent(current.primaryEmail)}`,
              "_blank"
            );
          }
          break;
        case "d":
          e.preventDefault();
          dispatch(() => snoozeContactAction(current.contactId, "1d"));
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, current, items.length]);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${selected}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  if (items.length === 0) {
    return anyoneOnACadence ? (
      <EmptyState compact icon={PartyPopper} title="You're all caught up">
        Nobody is due a message today. People come back here when their keep-in-touch
        rhythm says it has been long enough.
      </EmptyState>
    ) : (
      <EmptyState
        compact
        icon={HeartHandshake}
        title="Nobody is on a keep-in-touch rhythm yet"
        action={
          <Button asChild size="sm">
            <Link href="/keep-in-touch">Choose who to keep in touch with</Link>
          </Button>
        }
      >
        Pick the people who matter and how often you want to be in touch — every month, every
        three months. When it has been too long, they show up here.
      </EmptyState>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="hidden text-xs text-muted-foreground md:block">
          Select someone, then <Kbd>l</Kbd> to log a catch-up or <Kbd>s</Kbd> to snooze.{" "}
          <Kbd>?</Kbd> shows every shortcut.
        </p>
        <span className="flex-1 md:hidden" />
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          title="Moves everyone who is due on to the coming weekdays, a few a day, the most important first"
          onClick={() => dispatch(() => snoozeAllAction())}
        >
          <CalendarClock />
          Spread over coming days ({items.length})
        </Button>
      </div>
      <ol ref={listRef} className="space-y-1.5">
        {items.map((item, i) => {
          const logging = mode.kind === "log" && mode.contactId === item.contactId;
          const snoozing = mode.kind === "snooze" && mode.contactId === item.contactId;
          return (
            <li
              key={item.contactId}
              data-index={i}
              onClick={() => setSelected(i)}
              className={cn(
                "group flex cursor-default flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-3 py-2 transition-colors",
                i === selected
                  ? "border-primary/50 bg-accent/50 ring-1 ring-primary/25"
                  : "border-border hover:border-border hover:bg-accent/30"
              )}
            >
              <ContactAvatar
                contactId={item.contactId}
                name={item.displayName}
                hasPhoto={item.hasPhoto}
                size="sm"
              />
              <span className="flex min-w-0 flex-1 items-center gap-1.5 sm:w-52 sm:flex-none">
                <Link
                  href={`/contacts/${item.contactId}`}
                  onClick={(e) => e.stopPropagation()}
                  className="truncate text-[13px] font-medium underline-offset-2 hover:underline"
                >
                  {item.displayName}
                </Link>
                {item.starred ? (
                  <Star className="size-3 shrink-0 fill-warning text-warning" />
                ) : null}
              </span>
              <span className="hidden min-w-0 flex-1 truncate text-xs text-muted-foreground sm:block">
                {[item.title, item.company].filter(Boolean).join(" · ")}
              </span>
              <span
                className={cn(
                  "whitespace-nowrap text-xs",
                  item.daysOverdue > 7
                    ? "font-medium text-overdue"
                    : "text-muted-foreground"
                )}
              >
                {item.daysOverdue === 0
                  ? "due today"
                  : `${item.daysOverdue}d overdue`}
              </span>

              {/* What you can do about this person, without knowing a shortcut. */}
              <span className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                {aiEnabled && <DraftDialog contactId={item.contactId} label="Draft" />}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  aria-label={`Log a catch-up with ${item.displayName}`}
                  title="We caught up — log it (l)"
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setSelected(i);
                    setMode({ kind: "log", contactId: item.contactId });
                    requestAnimationFrame(() => logInputRef.current?.focus());
                  }}
                >
                  <Check />
                  <span className="hidden lg:inline">Caught up</span>
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={pending}
                      aria-label={`Snooze ${item.displayName}`}
                      title="Not now — snooze (s)"
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <CalendarClock />
                      <span className="hidden lg:inline">Snooze</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuLabel>Remind me again</DropdownMenuLabel>
                    {SNOOZES.map(([preset, label]) => (
                      <DropdownMenuItem
                        key={preset}
                        onSelect={() => dispatch(() => snoozeContactAction(item.contactId, preset))}
                      >
                        {label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                {item.primaryEmail ? (
                  <Button
                    asChild
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <a
                      href={`mailto:${item.primaryEmail}`}
                      aria-label={`Email ${item.displayName}`}
                      title={`Email ${item.primaryEmail}`}
                    >
                      <Mail />
                    </a>
                  </Button>
                ) : null}
              </span>

              {snoozing && (
                <span className="basis-full rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">
                  Snooze for: <Kbd>1</Kbd> day · <Kbd>3</Kbd> days · <Kbd>7</Kbd> days ·{" "}
                  <Kbd>m</Kbd> a month · <Kbd>Esc</Kbd> to cancel
                </span>
              )}
              {logging && (
                <form
                  className="flex basis-full items-center gap-1.5"
                  onClick={(e) => e.stopPropagation()}
                  onSubmit={(e) => {
                    e.preventDefault();
                    dispatch(() =>
                      logInteractionAction(item.contactId, {
                        kind: "manual",
                        title: logTitle.trim(),
                        occurredAt: Date.now(),
                      })
                    );
                  }}
                >
                  <Input
                    ref={logInputRef}
                    value={logTitle}
                    onChange={(e) => setLogTitle(e.target.value)}
                    placeholder="what happened? (optional) — Enter to log"
                    aria-label={`What happened with ${item.displayName}`}
                    className="h-8 min-w-0 flex-1 text-xs"
                  />
                  <Button type="submit" size="sm" disabled={pending}>
                    Log it
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setMode({ kind: "idle" })}
                  >
                    Cancel
                  </Button>
                </form>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="rounded border border-border bg-muted px-1 py-px font-sans text-xs font-medium text-foreground">
      {children}
    </kbd>
  );
}

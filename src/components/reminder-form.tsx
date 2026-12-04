"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTimezone } from "@/components/timezone-context";
import { wallClock } from "@/lib/time";
import {
  createReminderAction,
  updateReminderAction,
} from "@/server/reminders";

const RECURRENCE = [
  { value: "", label: "One-off" },
  { value: "FREQ=DAILY", label: "Daily" },
  { value: "FREQ=WEEKLY", label: "Weekly" },
  { value: "FREQ=WEEKLY;INTERVAL=2", label: "Every 2 weeks" },
  { value: "FREQ=MONTHLY", label: "Monthly" },
  { value: "FREQ=YEARLY", label: "Yearly" },
  { value: "custom", label: "Custom RRULE…" },
] as const;

type ContactHit = { id: number; name: string };

/** An existing reminder to edit in place — the form then saves instead of creating. */
export type ReminderInitial = {
  id: number;
  title: string;
  dueAt: number;
  rrule: string | null;
  /** Occurrences of a series cannot become rules of their own. */
  lockRecurrence: boolean;
  contact: ContactHit | null;
};


export function ReminderForm({
  defaultContact,
  initial,
  onDone,
}: {
  defaultContact?: ContactHit | null;
  initial?: ReminderInitial;
  onDone?: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState(initial?.title ?? "");
  // Dates and times here are the owner's clock (the timezone in
  // Settings) — the one every list shows them in — not the device's. The
  // server reads what is typed the same way.
  const timezone = useTimezone();
  // Starts at today: an empty date input renders as a blank box on iPhone
  // with no hint of what it is.
  const [date, setDate] = useState(() => wallClock(timezone, initial ? initial.dueAt : Date.now()).date);
  const [time, setTime] = useState(() => (initial ? wallClock(timezone, initial.dueAt).time : ""));
  const [recurrence, setRecurrence] = useState<string>(() => {
    const r = initial?.rrule ?? "";
    if (!r) return "";
    return RECURRENCE.some((o) => o.value === r) ? r : "custom";
  });
  const [customRrule, setCustomRrule] = useState(initial?.rrule ?? "");
  const [contact, setContact] = useState<ContactHit | null>(
    initial ? initial.contact : (defaultContact ?? null)
  );
  const [contactQuery, setContactQuery] = useState("");
  const [contactHits, setContactHits] = useState<ContactHit[]>([]);
  const seq = useRef(0);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const q = contactQuery.trim();
    if (!q) return;
    const mySeq = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { results: ContactHit[] };
        if (mySeq === seq.current) setContactHits(data.results.slice(0, 5));
      } catch {
        // ignore network hiccups
      }
    }, 150);
    return () => clearTimeout(t);
  }, [contactQuery]);

  const rrule = recurrence === "custom" ? customRrule : recurrence;
  const fieldId = useId();

  return (
    <form
      ref={formRef}
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.set(
          "payload",
          JSON.stringify({
            title,
            dueDate: date,
            dueTime: time,
            rrule,
            contactId: contact?.id ?? null,
          })
        );
        startTransition(async () => {
          const res = initial
            ? await updateReminderAction(initial.id, fd)
            : await createReminderAction({}, fd);
          if (res.error) {
            setError(res.error);
            return;
          }
          setError(null);
          if (initial) {
            router.refresh();
            onDone?.();
            return;
          }
          setTitle("");
          setContact(null);
          setContactQuery("");
          setContactHits([]);
          router.refresh();
        });
      }}
      className="space-y-3 rounded-lg border border-border bg-card p-3 shadow-xs"
    >
      <div
        className={
          initial?.lockRecurrence
            ? "grid gap-2 sm:grid-cols-[minmax(0,1fr)_9.5rem_7.5rem]"
            : "grid gap-2 sm:grid-cols-[minmax(0,1fr)_9.5rem_7.5rem_10rem]"
        }
      >
        <div className="space-y-1">
          <Label htmlFor={`${fieldId}-title`} className="block text-xs text-muted-foreground">
            Reminder
          </Label>
          <Input
            id={`${fieldId}-title`}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Follow up about the intro…"
            required
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${fieldId}-date`} className="block text-xs text-muted-foreground">
            Date
          </Label>
          <Input
            id={`${fieldId}-date`}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            required
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${fieldId}-time`} className="block text-xs text-muted-foreground">
            Time <span className="font-normal">(9:00 if empty)</span>
          </Label>
          <Input
            id={`${fieldId}-time`}
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
          />
        </div>
        {!initial?.lockRecurrence && (
          <div className="space-y-1">
            <Label htmlFor={`${fieldId}-repeat`} className="block text-xs text-muted-foreground">
              Repeats
            </Label>
            <select
              id={`${fieldId}-repeat`}
              value={recurrence}
              onChange={(e) => setRecurrence(e.target.value)}
              className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-[13px] shadow-xs"
            >
              {RECURRENCE.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {recurrence === "custom" && (
        <div className="space-y-1">
          <Label htmlFor={`${fieldId}-rule`} className="block text-xs text-muted-foreground">
            Custom rule, in calendar (RRULE) form
          </Label>
          <Input
            id={`${fieldId}-rule`}
            value={customRrule}
            onChange={(e) => setCustomRrule(e.target.value)}
            placeholder="FREQ=MONTHLY;BYDAY=2TU (2nd Tuesday monthly)"
            className="font-mono text-xs"
          />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1">
          {contact ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-accent px-2.5 py-1 text-xs">
              About {contact.name}
              <button
                type="button"
                aria-label="Detach contact"
                onClick={() => setContact(null)}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </span>
          ) : (
            <Input
              value={contactQuery}
              onChange={(e) => {
                setContactQuery(e.target.value);
                if (!e.target.value.trim()) {
                  seq.current++;
                  setContactHits([]);
                }
              }}
              aria-label="Attach a contact"
              placeholder="About someone? Type a name (optional)"
              className="sm:max-w-xs"
            />
          )}
          {!contact && contactHits.length > 0 && (
            <div className="absolute z-10 mt-1 w-full rounded-md border border-border bg-popover p-1 shadow-md sm:max-w-xs">
              {contactHits.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setContact(c);
                    setContactQuery("");
                    setContactHits([]);
                  }}
                  className="block w-full rounded px-2 py-1 text-left text-[13px] hover:bg-accent"
                >
                  {c.name}
                </button>
              ))}
            </div>
          )}
        </div>
        {initial && onDone ? (
          <Button type="button" variant="ghost" size="sm" onClick={onDone}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" size="sm" disabled={pending || !title || !date}>
          {initial ? (pending ? "Saving…" : "Save") : pending ? "Adding…" : "Add reminder"}
        </Button>
      </div>

      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </form>
  );
}

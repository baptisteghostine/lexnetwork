"use client";

import { useState, useTransition } from "react";
import {
  Bell,
  Briefcase,
  Calendar,
  Handshake,
  Mail,
  MessageSquare,
  Trash2,
} from "lucide-react";

import { ConfirmDelete } from "@/components/confirm-delete";
import { AiNoteSummary } from "@/components/ai-note-summary";
import { NoteEditor } from "@/components/note-editor";
import { bodyFromMeta } from "@/lib/imports/linkedin";
import { Button } from "@/components/ui/button";
import { createNoteAction, deleteInteractionAction } from "@/server/notes";
import type { TimelineItem } from "@/server/queries";
import { useFormatDate } from "@/components/timezone-context";
import { isInlineImage } from "@/lib/notes/attachments";

/** SPEC §2/§9: email rows carry an "open in Gmail" link built from the
 * stored thread id — there is no body to show, only a way back to it. */
/** An email that came back undelivered (SPEC §17). */
function isBounced(meta: string | null): boolean {
  if (!meta || !meta.includes('"bounced"')) return false;
  try {
    return (JSON.parse(meta) as { bounced?: unknown }).bounced === true;
  } catch {
    return false;
  }
}

function gmailThreadUrl(meta: string | null): string | null {
  if (!meta) return null;
  try {
    const parsed = JSON.parse(meta) as { threadId?: unknown };
    return typeof parsed.threadId === "string" &&
      /^[a-zA-Z0-9_-]+$/.test(parsed.threadId)
      ? `https://mail.google.com/mail/u/0/#all/${parsed.threadId}`
      : null;
  } catch {
    return null;
  }
}

export function AddNoteButton({ contactId }: { contactId: number }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          await createNoteAction(contactId);
        })
      }
    >
      {pending ? "…" : "Add note"}
    </Button>
  );
}

const KIND_ICON: Record<string, React.ReactNode> = {
  email: <Mail className="size-3.5" />,
  meeting: <Calendar className="size-3.5" />,
  message: <MessageSquare className="size-3.5" />,
  manual: <Handshake className="size-3.5" />,
  reminder_fired: <Bell className="size-3.5" />,
};

const KIND_LABEL: Record<string, string> = {
  email: "Email",
  meeting: "Meeting",
  message: "Message",
  manual: "Caught up",
  reminder_fired: "Reminder",
};

/** Marks what the owner's Claude wrote through the connector (SPEC §14). */
function ByClaude() {
  return (
    <span
      title="Added by Claude through the connector. Undo it from Settings → Claude connector."
      className="whitespace-nowrap rounded-full bg-primary/10 px-1.5 py-px text-[11px] font-medium text-primary"
    >
      Claude
    </span>
  );
}

function When({ at }: { at: number }) {
  const fmt = useFormatDate();
  // Phones get "22 Aug"; the full date and time would wrap to five lines
  // in the row's last column.
  return (
    <span className="whitespace-nowrap text-xs text-muted-foreground">
      <span className="md:hidden">{fmt(at, { month: "short", day: "numeric" })}</span>
      <span className="hidden md:inline">
        {fmt(at, { dateStyle: "medium", timeStyle: "short" })}
      </span>
    </span>
  );
}

// Dex pattern: a filter control at the top of the timeline narrows to one
// activity type instantly.
const FILTERS = [
  { key: "all", label: "All" },
  { key: "notes", label: "Notes" },
  { key: "interactions", label: "Interactions" },
] as const;
type FilterKey = (typeof FILTERS)[number]["key"];

export function Timeline({
  items,
  newestNoteId,
  aiEnabled = false,
  summarizeThreshold = 1500,
  agentNoteIds = [],
}: {
  items: TimelineItem[];
  newestNoteId: number | null;
  aiEnabled?: boolean;
  summarizeThreshold?: number;
  /** Notes written by the agent — notes carry no source column of their own. */
  agentNoteIds?: number[];
}) {
  const [filter, setFilter] = useState<FilterKey>("all");
  const byAgent = new Set(agentNoteIds);
  if (items.length === 0) {
    return (
      <p className="py-6 text-center text-xs text-muted-foreground">
        No notes or interactions yet. Log a catch-up or jot a note — anything
        that counts as a touch keeps this person off the overdue list.
      </p>
    );
  }
  const visible = items.filter((i) =>
    filter === "all"
      ? true
      : filter === "notes"
        ? i.type === "note"
        : // A note ticked "counts as interaction" is one (SPEC §3).
          i.type === "interaction" ||
          i.type === "change" ||
          (i.type === "note" && i.note.countsForTouch)
  );
  return (
    <div className="space-y-2">
      <div className="flex gap-1">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            onClick={() => setFilter(f.key)}
            className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors ${
              filter === f.key
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:text-foreground"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>
      {visible.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">
          Nothing of this type yet.
        </p>
      ) : null}
      <ol className="space-y-2">
        {visible.map((item) =>
        item.type === "change" ? (
          <li
            key={`c${item.change.id}`}
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-md border border-border/60 px-3 py-2 md:flex-nowrap"
          >
            <span className="text-muted-foreground">
              <Briefcase className="size-3.5" />
            </span>
            <span className="whitespace-nowrap text-[13px] font-medium capitalize">
              {item.change.field} change
            </span>
            <span className="order-last basis-full text-[13px] text-muted-foreground md:order-none md:min-w-0 md:basis-auto md:truncate">
              {item.change.oldValue ?? "—"} → {item.change.newValue ?? "—"}
            </span>
            <span className="flex-1" />
            <When at={item.at} />
          </li>
        ) : item.type === "note" ? (
          <li key={`n${item.note.id}`}>
            {item.mentionedOnly ? (
              <div className="rounded-md border border-dashed border-border p-3">
                <p className="mb-1 text-xs text-muted-foreground">
                  Mentioned in a note · <When at={item.at} />
                </p>
                <NoteEditor
                  noteId={item.note.id}
                  initialBody={item.note.bodyMd}
                  countsForTouch={item.note.countsForTouch}
                  updatedAt={item.note.updatedAt}
                  attachments={item.attachments.map((a) => ({
                    id: a.id,
                    filename: a.filename,
                    mime: a.mime,
                    url: `/api/attachments/${a.id}`,
                    isImage: isInlineImage(a.mime),
                  }))}
                  createdAt={item.note.createdAt}
                  startInEdit={false}
                />
              </div>
            ) : (
              <>
                {byAgent.has(item.note.id) && (
                  <p className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <ByClaude /> wrote this note
                  </p>
                )}
                {aiEnabled && (
                  <AiNoteSummary
                    noteId={item.note.id}
                    bodyLength={item.note.bodyMd.length}
                    summary={item.note.summaryAi}
                    threshold={summarizeThreshold}
                  />
                )}
                <NoteEditor
                  noteId={item.note.id}
                  initialBody={item.note.bodyMd}
                  countsForTouch={item.note.countsForTouch}
                  updatedAt={item.note.updatedAt}
                  attachments={item.attachments.map((a) => ({
                    id: a.id,
                    filename: a.filename,
                    mime: a.mime,
                    url: `/api/attachments/${a.id}`,
                    isImage: isInlineImage(a.mime),
                  }))}
                  createdAt={item.note.createdAt}
                  startInEdit={item.note.id === newestNoteId}
                />
              </>
            )}
          </li>
        ) : (
          <li
            key={`i${item.interaction.id}`}
            // A WhatsApp day carries its messages underneath, so its row
            // may wrap; the others stay on one line.
            className={`group flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-md border border-border/60 px-3 py-2 ${
              item.interaction.source === "whatsapp" ? "" : "md:flex-nowrap"
            }`}
          >
            <span className="text-muted-foreground">
              {KIND_ICON[item.interaction.kind] ?? KIND_ICON.manual}
            </span>
            <span className="whitespace-nowrap text-[13px] font-medium">
              {item.interaction.source === "whatsapp"
                ? "WhatsApp"
                : (KIND_LABEL[item.interaction.kind] ?? item.interaction.kind)}
            </span>
            {item.interaction.title ? (
              <span className="order-last basis-full text-[13px] text-muted-foreground md:order-none md:min-w-0 md:basis-auto md:truncate">
                {item.interaction.source === "whatsapp"
                  ? item.interaction.title.replace(/^WhatsApp · /, "")
                  : item.interaction.title}
              </span>
            ) : null}
            {item.interaction.kind === "message" && bodyFromMeta(item.interaction.meta) && (
              <details className="order-last basis-full text-[12px]">
                <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                  {item.interaction.source === "whatsapp" ? "Messages" : "Full message"}
                </summary>
                <p className="mt-1 whitespace-pre-wrap rounded-md border border-border/60 bg-accent/20 px-2.5 py-1.5 leading-relaxed">
                  {bodyFromMeta(item.interaction.meta)}
                </p>
              </details>
            )}
            {item.interaction.kind === "email" &&
              gmailThreadUrl(item.interaction.meta) && (
                <a
                  href={gmailThreadUrl(item.interaction.meta)!}
                  target="_blank"
                  rel="noreferrer"
                  className="order-last whitespace-nowrap text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline md:order-none"
                >
                  Open in Gmail
                </a>
              )}
            {isBounced(item.interaction.meta) && (
              <span
                className="rounded border border-destructive/40 px-1 text-[11px] uppercase tracking-wide text-destructive"
                title="This email came back undelivered. It does not count as contact, and nobody is waiting on a reply to it."
              >
                bounced
              </span>
            )}
            {item.interaction.source === "agent" && <ByClaude />}
            <span className="flex-1" />
            <When at={item.at} />
            {(item.interaction.source === "user" || item.interaction.source === "agent") && (
              <ConfirmDelete
                title="Remove this from the timeline?"
                description="It will no longer count as having been in touch, so when they are next due may change. This cannot be undone."
                confirmLabel="Remove"
                onConfirm={() => deleteInteractionAction(item.interaction.id)}
              >
                <button
                  aria-label="Delete interaction"
                  className="text-muted-foreground transition-opacity hover:text-destructive md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </ConfirmDelete>
            )}
          </li>
        )
      )}
      </ol>
    </div>
  );
}

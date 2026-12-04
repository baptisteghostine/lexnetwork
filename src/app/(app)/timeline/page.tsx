import Link from "next/link";
import { desc, eq, isNotNull } from "drizzle-orm";
import { Bell, Calendar, Handshake, History, Mail, MessageSquare, StickyNote } from "lucide-react";

import { ContactAvatar } from "@/components/contact-avatar";
import { db } from "@/db/client";
import { contacts, interactions, notes } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { ownerTimezone } from "@/lib/settings";
import { formatInZone } from "@/lib/time";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";

export const dynamic = "force-dynamic";

const KIND_META: Record<string, { icon: React.ReactNode; label: string }> = {
  note: { icon: <StickyNote className="size-3.5" />, label: "Note" },
  email: { icon: <Mail className="size-3.5" />, label: "Email" },
  meeting: { icon: <Calendar className="size-3.5" />, label: "Meeting" },
  message: { icon: <MessageSquare className="size-3.5" />, label: "Message" },
  manual: { icon: <Handshake className="size-3.5" />, label: "Caught up" },
  reminder_fired: { icon: <Bell className="size-3.5" />, label: "Reminder" },
};

const FILTERS = [
  { key: "all", label: "All" },
  { key: "note", label: "Notes" },
  { key: "manual", label: "Caught up" },
  { key: "reminder_fired", label: "Reminders" },
] as const;

type Item = {
  key: string;
  at: number;
  kind: string;
  text: string;
  contactId: number;
  contactName: string;
  contactHasPhoto: boolean;
};

export default async function GlobalTimelinePage({
  searchParams,
}: PageProps<"/timeline">) {
  const tz = ownerTimezone();
  // Pages guard themselves — see contacts/page.tsx for why.
  await requireAuth();
  const params = await searchParams;
  const kindFilter = FILTERS.some((f) => f.key === params.kind)
    ? String(params.kind)
    : "all";

  const interactionRows =
    kindFilter === "note"
      ? []
      : db
          .select({
            id: interactions.id,
            kind: interactions.kind,
            occurredAt: interactions.occurredAt,
            title: interactions.title,
            contactId: interactions.contactId,
            contactName: contacts.displayName,
            photoPath: contacts.photoPath,
          })
          .from(interactions)
          .innerJoin(contacts, eq(contacts.id, interactions.contactId))
          .where(
            kindFilter === "all"
              ? undefined
              : eq(interactions.kind, kindFilter)
          )
          .orderBy(desc(interactions.occurredAt))
          .limit(100)
          .all();

  const noteRows =
    kindFilter === "all" || kindFilter === "note"
      ? db
          .select({
            id: notes.id,
            createdAt: notes.createdAt,
            bodyMd: notes.bodyMd,
            contactId: notes.contactId,
            contactName: contacts.displayName,
            photoPath: contacts.photoPath,
          })
          .from(notes)
          .innerJoin(contacts, eq(contacts.id, notes.contactId))
          .where(isNotNull(notes.contactId))
          .orderBy(desc(notes.createdAt))
          .limit(100)
          .all()
      : [];

  const items: Item[] = [
    ...interactionRows.map((r) => ({
      key: `i${r.id}`,
      at: r.occurredAt,
      kind: r.kind,
      text: r.title ?? (KIND_META[r.kind]?.label || r.kind),
      contactId: r.contactId,
      contactName: r.contactName,
      contactHasPhoto: r.photoPath !== null,
    })),
    ...noteRows.map((r) => ({
      key: `n${r.id}`,
      at: r.createdAt,
      kind: "note",
      text: r.bodyMd.replaceAll(/\s+/g, " ").slice(0, 140) || "Empty note",
      contactId: r.contactId as number,
      contactName: r.contactName,
      contactHasPhoto: r.photoPath !== null,
    })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 100);

  return (
    <div>
      <PageHeader
        title="Timeline"
        description="Every note and catch-up across everyone you know, newest first."
        actions={
          <div className="flex gap-1 overflow-x-auto">
            {FILTERS.map((f) => (
              <Link
                key={f.key}
                href={f.key === "all" ? "/timeline" : `/timeline?kind=${f.key}`}
                aria-current={kindFilter === f.key ? "page" : undefined}
                className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                  kindFilter === f.key
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:text-foreground"
                }`}
              >
                {f.label}
              </Link>
            ))}
          </div>
        }
      />
      <div className="mx-auto w-full max-w-3xl px-5 py-5">
        {items.length === 0 ? (
          <EmptyState icon={History} title="Nothing on the timeline yet">
            Every note you write and every catch-up — logged by you, or picked up from your
            calendar and email — lands here, newest first, across everyone you know.
          </EmptyState>
        ) : (
          <ol className="space-y-1">
            {items.map((item) => (
              <li key={item.key}>
                <Link
                  href={`/contacts/${item.contactId}`}
                  className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-md border border-border/60 px-3 py-2 transition-colors hover:bg-accent/50 md:flex-nowrap"
                >
                  <span className="text-muted-foreground">
                    {KIND_META[item.kind]?.icon ?? KIND_META.manual.icon}
                  </span>
                  <ContactAvatar
                    contactId={item.contactId}
                    name={item.contactName}
                    hasPhoto={item.contactHasPhoto}
                    size="sm"
                  />
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium md:w-40 md:flex-none">
                    {item.contactName}
                  </span>
                  <span className="order-last line-clamp-2 basis-full text-[12px] text-muted-foreground md:order-none md:line-clamp-none md:min-w-0 md:flex-1 md:basis-auto md:truncate">
                    {item.text}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatInZone(tz, item.at, { month: "short", day: "numeric" })}
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

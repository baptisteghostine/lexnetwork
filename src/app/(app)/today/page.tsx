import Link from "next/link";
import { Cake, Star } from "lucide-react";

import { ContactAvatar } from "@/components/contact-avatar";
import { GettingStarted } from "@/components/getting-started";
import { PageHeader, SectionTitle } from "@/components/page-header";
import { TodayAgenda } from "@/components/today-agenda";
import { TodayChanges } from "@/components/today-changes";
import { TodayFollowups } from "@/components/today-followups";
import { TodayQueue, type DueItem } from "@/components/today-queue";
import { TodayReminders } from "@/components/today-reminders";
import { TodayResurface } from "@/components/today-resurface";
import { TodaySuggestions } from "@/components/today-suggestions";
import { requireAuth } from "@/lib/auth";
import { formatInZone, now as currentTime } from "@/lib/time";
import { aiEnabled } from "@/server/ai-client";
import { openSuggestions } from "@/server/sync/suggestions";
import { getOnboarding } from "@/server/onboarding";
import { getTodayData } from "@/server/today-data";

export const dynamic = "force-dynamic";

export default async function TodayPage() {
  // Pages guard themselves — see contacts/page.tsx for why.
  await requireAuth();
  const now = currentTime();
  const data = getTodayData(now);
  const suggestions = openSuggestions(now, 5);

  const items: DueItem[] = data.dueContacts.map((c) => ({
    contactId: c.contactId,
    displayName: c.displayName,
    company: c.company,
    title: c.title,
    starred: c.starred,
    hasPhoto: c.hasPhoto,
    daysOverdue: c.daysOverdue,
    primaryEmail: c.primaryEmail,
  }));

  const signalChanges = data.changes.filter((c) => !c.lowSignal).length;
  const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);
  // What today holds, as links to each part of the page.
  const glance = [
    { n: data.reminders.length, label: plural(data.reminders.length, "reminder"), href: "#reminders" },
    { n: data.agenda.length, label: plural(data.agenda.length, "meeting"), href: "#agenda" },
    { n: data.followups.length, label: "to debrief", href: "#debrief" },
    { n: items.length, label: "to catch up with", href: "#keep-in-touch" },
    { n: signalChanges, label: plural(signalChanges, "network update"), href: "#updates" },
    { n: data.awaitingReply.length, label: "awaiting a reply", href: "#awaiting" },
    { n: data.draftsToSend, label: `${plural(data.draftsToSend, "draft")} to send`, href: "/outreach" },
    { n: data.birthdays.length, label: plural(data.birthdays.length, "birthday"), href: "#birthdays" },
    { n: suggestions.total, label: "to add", href: "#met" },
  ].filter((g) => g.n > 0);
  const onboarding = getOnboarding();
  const dateLabel = formatInZone(data.timezone, now, { weekday: "long", day: "numeric", month: "long" });

  return (
    <div>
      <PageHeader title="Today" meta={dateLabel} />
      <div className="mx-auto w-full max-w-3xl space-y-7 px-5 py-5">
        {onboarding.show ? <GettingStarted onboarding={onboarding} /> : null}
        {glance.length > 1 ? (
          <nav aria-label="Today at a glance" className="flex flex-wrap gap-1.5">
            {glance.map((g) => (
              <a
                key={g.href}
                href={g.href}
                className="rounded-full border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
              >
                <span className="font-semibold tabular-nums text-foreground">{g.n}</span> {g.label}
              </a>
            ))}
          </nav>
        ) : null}
        {/* SPEC §12 section order: reminders → today's agenda → keep-in-touch
            → job changes → birthdays → worth reconnecting → people you met.
            The agenda moved up on 2026-09-20: a meeting in two hours is the
            most time-sensitive thing here and was sitting under a backlog
            of job-change cards. */}
        {data.reminders.length > 0 && (
          <section id="reminders" className="scroll-mt-4 space-y-2">
            <SectionTitle>Reminders</SectionTitle>
            <TodayReminders items={data.reminders} now={now} />
          </section>
        )}
        {data.agenda.length > 0 && (
          <section id="agenda" className="scroll-mt-4 space-y-2">
            <SectionTitle>Today&apos;s agenda</SectionTitle>
            <TodayAgenda items={data.agenda} timezone={data.timezone} now={now} />
          </section>
        )}
        {data.followups.length > 0 && (
          <section id="debrief" className="scroll-mt-4 space-y-2">
            <SectionTitle>After your meetings</SectionTitle>
            <TodayFollowups items={data.followups} timezone={data.timezone} />
          </section>
        )}
        <section id="keep-in-touch" className="scroll-mt-4 space-y-2">
          <SectionTitle
            aside={
              <Link href="/keep-in-touch" className="underline-offset-2 hover:text-foreground hover:underline">
                Who and how often →
              </Link>
            }
          >
            Keep in touch
          </SectionTitle>
          <TodayQueue items={items} aiEnabled={aiEnabled()} anyoneOnACadence={onboarding.hasCadence} />
        </section>
        {data.changes.length > 0 && (
          <section id="updates" className="scroll-mt-4 space-y-2">
            <SectionTitle>Network updates</SectionTitle>
            <TodayChanges
              items={data.changes}
              now={now}
              aiEnabled={aiEnabled()}
            />
          </section>
        )}
        {(data.awaitingReply.length > 0 || data.draftsToSend > 0) && (
          <section id="awaiting" className="scroll-mt-4 space-y-2">
            <SectionTitle
              aside={
                data.draftsToSend > 0 ? (
                  <Link href="/outreach" className="underline-offset-2 hover:text-foreground hover:underline">
                    {data.draftsToSend} draft{data.draftsToSend === 1 ? "" : "s"} to send →
                  </Link>
                ) : null
              }
            >
              Awaiting reply
            </SectionTitle>
            {data.awaitingReply.length > 0 ? (
              <ol className="space-y-1">
                {data.awaitingReply.map((a) => (
                  <li key={a.contactId}>
                    <Link
                      href={`/contacts/${a.contactId}`}
                      className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 rounded-md border border-border/60 px-3 py-2 transition-colors hover:bg-accent/50"
                    >
                      <span className="text-[13px] font-medium">{a.name}</span>
                      <span className="min-w-0 truncate text-xs text-muted-foreground">
                        {[a.company, a.campaignName].filter(Boolean).join(" · ")}
                      </span>
                      <span className="flex-1" />
                      <span className="text-xs text-muted-foreground">
                        {a.daysWaiting} days since your {a.sentSinceReply > 1 ? "follow-up" : "email"}
                      </span>
                    </Link>
                  </li>
                ))}
              </ol>
            ) : null}
          </section>
        )}
        {data.birthdays.length > 0 && (
          <section id="birthdays" className="scroll-mt-4 space-y-2">
            <SectionTitle>Birthdays this week</SectionTitle>
            <ol className="space-y-1">
              {data.birthdays.map((b) => (
                <li key={b.contactId}>
                  <Link
                    href={`/contacts/${b.contactId}`}
                    className="flex items-center gap-3 rounded-md border border-border/60 px-3 py-2 transition-colors hover:bg-accent/50"
                  >
                    <Cake className="size-3.5 shrink-0 text-primary" />
                    <ContactAvatar
                      contactId={b.contactId}
                      name={b.displayName}
                      hasPhoto={b.hasPhoto}
                      size="sm"
                    />
                    <span className="flex items-center gap-1.5 truncate text-[13px] font-medium">
                      {b.displayName}
                      {b.starred ? (
                        <Star className="size-3 shrink-0 fill-warning text-warning" />
                      ) : null}
                    </span>
                    {b.turns !== null ? (
                      <span className="text-xs text-muted-foreground">
                        turns {b.turns}
                      </span>
                    ) : null}
                    <span className="flex-1" />
                    <span className="text-xs text-muted-foreground">
                      {b.daysUntil === 0
                        ? "today 🎂"
                        : b.daysUntil === 1
                          ? "tomorrow"
                          : `in ${b.daysUntil} days`}
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          </section>
        )}
        {data.resurface.length > 0 && (
          <section id="reconnect" className="scroll-mt-4 space-y-2">
            <SectionTitle>Worth reconnecting</SectionTitle>
            <TodayResurface items={data.resurface} now={now} aiEnabled={aiEnabled()} />
          </section>
        )}
        {suggestions.rows.length > 0 && (
          <section id="met" className="scroll-mt-4 space-y-2">
            <SectionTitle>People you met</SectionTitle>
            <TodaySuggestions items={suggestions.rows} now={now} total={suggestions.total} />
          </section>
        )}
      </div>
    </div>
  );
}

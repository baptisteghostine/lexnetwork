import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm";

import { db } from "@/db/client";
import { contactChanges, contacts, interactions, notes } from "@/db/schema";
import {
  buildDigestPrompt,
  buildDigestSystem,
  digestAllowedIds,
  digestBriefFormat,
  parseDigestBrief,
  type DigestBrief,
  type DigestBriefInput,
} from "@/lib/ai/digest";
import { buildDigest, type DigestEmail, type DigestInput, type DigestLead } from "@/lib/digest/build";
import { getSmtpSettings, sendEmail } from "@/lib/digest/send";
import { getSetting, setSetting } from "@/lib/settings";
import { aiEnabled, callAi } from "@/server/ai-client";
import { ownerVoiceContext } from "@/server/ai-voice";
import { getTodayData, ownerTimezone, type TodayData } from "@/server/today-data";
import { runCountsLine } from "@/lib/agent/autopilot";
import { formatInZone } from "@/lib/time";
import { countQueuedAgentCalls } from "@/server/agent/ledger";
import { agentChangesSince, readAutopilot, runsFinishedSince } from "@/server/agent/runs";
import { AGENT_TOOLS } from "@/server/agent/tools";
import { DAY_MS } from "@/lib/cadence/engine";

// Digest = the Today page, mailed. Data comes from the same getTodayData
// call the page renders, satisfying the SPEC §3 "matches Today" AC. With
// AI on (SPEC §11, 2026-09-26) it opens with a brief written from that
// data plus what moved since the last digest; the list follows unchanged.

const HOUR_MS = 60 * 60 * 1000;

/** What happened since the last digest went out — the "news" half of the brief. */
function sinceLastDigest(now: number, data: TodayData): DigestBriefInput["since"] {
  const lastSent = getSetting<number>("digest.last_sent_at") ?? now - 24 * HOUR_MS;
  const count = (n: number | undefined) => n ?? 0;
  const interactionsLogged = count(
    db
      .select({ id: interactions.id })
      .from(interactions)
      .where(and(gt(interactions.createdAt, lastSent), eq(interactions.countsForTouch, true)))
      .all().length
  );
  const notesWritten = count(db.select({ id: notes.id }).from(notes).where(gt(notes.createdAt, lastSent)).all().length);
  const newContacts = count(
    db.select({ id: contacts.id }).from(contacts).where(and(gt(contacts.createdAt, lastSent), isNull(contacts.archivedAt))).all().length
  );
  const newChangeIds = new Set(
    db
      .select({ id: contactChanges.id })
      .from(contactChanges)
      .where(gt(contactChanges.detectedAt, lastSent))
      .all()
      .map((r) => r.id)
  );
  const newChanges = data.changes
    .filter((c) => !c.lowSignal && newChangeIds.has(c.id))
    .map((c) => ({
      contactId: c.contactId,
      name: c.contactName,
      diff: `${c.oldValue ?? "—"} → ${c.newValue ?? "—"}`,
      reason: c.triage?.reason || null,
    }));
  return {
    hoursAgo: Math.max(1, Math.round((now - lastSent) / HOUR_MS)),
    interactionsLogged,
    notesWritten,
    newContacts,
    newChanges,
  };
}

function briefInput(now: number, data: TodayData, dateLabel: string): DigestBriefInput {
  const dueIds = data.dueContacts.map((c) => c.contactId);
  const lastNoteBy = new Map<number, string>();
  if (dueIds.length > 0) {
    for (const n of db
      .select({ contactId: notes.contactId, body: notes.bodyMd })
      .from(notes)
      .where(inArray(notes.contactId, dueIds))
      .orderBy(desc(notes.createdAt))
      .all()) {
      if (n.contactId === null || lastNoteBy.has(n.contactId)) continue;
      const body = n.body.replace(/\s+/g, " ").trim();
      if (body) lastNoteBy.set(n.contactId, body.slice(0, 160));
    }
  }
  return {
    dateLabel,
    since: sinceLastDigest(now, data),
    reminders: data.reminders.map((r) => ({
      title: r.title,
      contactName: r.contactName,
      overdueDays: Math.max(0, Math.floor((now - r.dueAt) / DAY_MS)),
    })),
    agenda: data.agenda.map((a) => ({
      summary: a.summary,
      attendees: a.attendees.filter((x) => x.contactId !== null).map((x) => x.name ?? x.email),
    })),
    due: data.dueContacts.map((c) => ({
      contactId: c.contactId,
      name: c.displayName,
      title: c.title,
      company: c.company,
      daysOverdue: c.daysOverdue,
      starred: c.starred,
      lastNote: lastNoteBy.get(c.contactId) ?? null,
    })),
    changes: data.changes
      .filter((c) => !c.lowSignal)
      .map((c) => ({
        contactId: c.contactId,
        name: c.contactName,
        diff: `${c.oldValue ?? "—"} → ${c.newValue ?? "—"}`,
        reason: c.triage?.reason || null,
        significance: c.triage?.significance ?? null,
      })),
    birthdays: data.birthdays.map((b) => ({ contactId: b.contactId, name: b.displayName, daysUntil: b.daysUntil })),
    resurface: data.resurface.map((r) => ({
      contactId: r.contactId,
      name: r.displayName,
      monthsSince: r.lastInteractionAt === null ? null : Math.floor((now - r.lastInteractionAt) / (30 * DAY_MS)),
    })),
  };
}

/** How many of Claude's changes and runs the email lists — the newest; the rest are counted. */
const AGENT_CHANGES_SHOWN = 40;
const AGENT_RUNS_SHOWN = 10;

/**
 * What Claude did since the last digest (SPEC §14, Phase 17): exactly the
 * ledger rows the activity page would show for that stretch, plus the
 * runs that reported in it. It goes in the email as a list and is never
 * part of the brief's prompt — a run summary may describe mail Claude
 * read, which is not the in-app model's to see.
 */
export function agentDigestSection(now: number, timezone: string): NonNullable<DigestInput["agent"]> | null {
  const since = getSetting<number>("digest.last_sent_at") ?? now - 24 * HOUR_MS;
  const { rows: changes, total } = agentChangesSince(since, AGENT_CHANGES_SHOWN);
  const { runs, total: runTotal } = runsFinishedSince(since, now, AGENT_RUNS_SHOWN);
  if (total === 0 && runs.length === 0) return null;
  const when = (ms: number) => formatInZone(timezone, ms, { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const titles = new Map(AGENT_TOOLS.map((t) => [t.name, t.title]));
  return {
    unattended: readAutopilot().enabled,
    moreRuns: Math.max(0, runTotal - runs.length),
    runs: runs.map((r) => ({
      when: when(r.finishedAt ?? r.startedAt),
      counts: runCountsLine(r),
      summary: r.summary,
      stoppedEarly: r.status === "partial",
    })),
    forOwner: runs.flatMap((r) => r.forOwner.map((n) => ({ text: n.text, contactName: n.contactName }))),
    changes: changes.map((c) => ({
      // A proposal's stored summary is in the past tense of something that
      // has not happened; name the action instead, as the activity page does.
      summary:
        c.status === "queued" || c.status === "rejected" || !c.summary
          ? `${titles.get(c.tool) ?? c.tool}${c.contactName ? ` — ${c.contactName}` : ""}`
          : c.summary,
      when: when(c.createdAt),
      state: c.status === "queued" ? "waiting" : c.status === "rejected" ? "rejected" : c.undone ? "undone" : "done",
    })),
    moreChanges: Math.max(0, total - changes.length),
    waiting: countQueuedAgentCalls(),
  };
}

async function writeBrief(input: DigestBriefInput): Promise<DigestBrief | null> {
  if (!aiEnabled()) return null;
  try {
    const result = await callAi({
      feature: "digest",
      system: buildDigestSystem(ownerVoiceContext()),
      prompt: buildDigestPrompt(input),
      maxTokens: 1500,
      outputFormat: digestBriefFormat(),
    });
    if (!result.ok) {
      console.error("[rolo-digest] brief failed:", result.error);
      return null;
    }
    return parseDigestBrief(result.text, digestAllowedIds(input));
  } catch (err) {
    // The list-only digest is still a digest — never let the model's
    // outage take the morning email with it.
    console.error("[rolo-digest] brief threw:", err);
    return null;
  }
}

/**
 * Anything in the brief's input that is tied to today: a reminder, a
 * meeting, a birthday, news since the last digest. Overdue keep-in-touch
 * contacts alone are not — they are the same list every morning, which
 * is what "only when something changed" exists to skip. The model's
 * `quiet` is advisory; this is the floor it cannot talk the digest under.
 */
export function hasTimeBoundItems(input: DigestBriefInput): boolean {
  return (
    input.reminders.length > 0 ||
    input.agenda.length > 0 ||
    input.birthdays.length > 0 ||
    input.since.newChanges.length > 0
  );
}

export async function buildTodayDigest(
  now: number,
  opts: {
    /** false: an empty digest is returned list-only, without spending a model call. */
    briefWhenEmpty?: boolean;
  } = {}
): Promise<DigestEmail & { brief: DigestBrief | null; timeBound: boolean }> {
  const data = getTodayData(now);
  const dateLabel = new Intl.DateTimeFormat("en-US", {
    timeZone: data.timezone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(now);
  const input = briefInput(now, data, dateLabel);
  const agent = agentDigestSection(now, data.timezone);
  // What Claude changed or left to decide since the last digest is news,
  // like a fresh job change: the model cannot call that morning quiet. A
  // run that found nothing is not.
  // …and neither is what Claude did in a conversation the owner was in.
  const agentNews =
    agent !== null && agent.unattended && (agent.changes.length > 0 || agent.forOwner.length > 0 || agent.runs.some((r) => r.stoppedEarly));
  const timeBound = hasTimeBoundItems(input) || agentNews;
  const appUrl = getSetting<string>("app_url") ?? "http://localhost:3000";
  const lists = {
    dateLabel,
    appUrl,
    agent,
    reminders: input.reminders,
    dueContacts: data.dueContacts.map((c) => ({
      displayName: c.displayName,
      title: c.title,
      company: c.company,
      daysOverdue: c.daysOverdue,
      starred: c.starred,
    })),
    changes: data.changes
      .filter((c) => !c.lowSignal)
      .map((c) => ({
        displayName: c.contactName,
        field: c.field,
        oldValue: c.oldValue,
        newValue: c.newValue,
        reason: c.triage?.reason || null,
      })),
    birthdays: data.birthdays.map((b) => ({
      displayName: b.displayName,
      daysUntil: b.daysUntil,
      turns: b.turns,
    })),
    resurface: data.resurface.map((r) => ({
      displayName: r.displayName,
      title: r.title,
      company: r.company,
      monthsSince:
        r.lastInteractionAt === null
          ? null
          : Math.floor((now - r.lastInteractionAt) / (30 * DAY_MS)),
      interactionCount: r.interactionCount,
    })),
  };
  const listOnly = buildDigest({ ...lists, lead: null });
  if (listOnly.empty && opts.briefWhenEmpty === false) return { ...listOnly, brief: null, timeBound };
  const brief = await writeBrief(input);
  const names = new Map<number, string>();
  for (const list of [input.due, input.changes, input.since.newChanges, input.birthdays, input.resurface]) {
    for (const x of list) names.set(x.contactId, x.name);
  }
  const lead: DigestLead | null = brief
    ? {
        headline: brief.headline,
        narrative: brief.narrative,
        picks: brief.picks.map((p) => ({ ...p, name: names.get(p.contactId) ?? `#${p.contactId}` })),
      }
    : null;
  return { ...buildDigest({ ...lists, lead }), brief, timeBound };
}

export type DigestResult = "sent" | "skipped-empty" | "skipped-quiet";

export async function runDigest(now: number): Promise<DigestResult> {
  // Same failure sendEmail would raise, before a model call is spent on a
  // brief that has nowhere to go.
  if (!getSmtpSettings()) throw new Error("SMTP is not configured — set it up in Settings.");
  const sendWhenEmpty = getSetting<boolean>("digest.send_when_empty") ?? false;
  const onlyWhenChanged = getSetting<boolean>("digest.only_when_changed") ?? false;
  const email = await buildTodayDigest(now, { briefWhenEmpty: sendWhenEmpty });
  if (email.empty && !sendWhenEmpty) return "skipped-empty";
  // The model may call a morning quiet only when nothing in it is tied to
  // today — a due reminder or a fresh job change always goes out.
  if (onlyWhenChanged && email.brief?.quiet && !email.timeBound) return "skipped-quiet";
  await sendEmail(email);
  setSetting("digest.last_sent_at", now);
  return "sent";
}

export { ownerTimezone };

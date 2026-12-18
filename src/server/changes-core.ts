import "server-only";

import { inArray } from "drizzle-orm";

import { db, rawDb } from "@/db/client";
import { contactChanges } from "@/db/schema";
import { isRelevantChange, settleReason, type SettleReason } from "@/lib/changes/settle";
import { getSetting, setSetting } from "@/lib/settings";
import { trackedFirms } from "@/server/tracked-firms";

// Keeping the job-change pile to what is news (SPEC §5, 2026-12-18). The
// rules are in lib/changes/settle.ts; this applies them. Not a "use
// server" file: the scheduler and the Today query call it.

const SETTLED_KEY = "changes.settled";

export type SettledTally = { at: number; reworded: number; headlineTitle: number; expired: number };

/** What the sweeps have cleared so far, for the line under Today's list. */
export function settledTally(): SettledTally | null {
  return getSetting<SettledTally>(SETTLED_KEY) ?? null;
}

/**
 * Clear every open change that is not news: dismissed, exactly as the
 * owner's own click would, so the row stays on the timeline and nothing
 * mails it. Runs on the scheduler; cheap, since it reads open rows only.
 */
export function settleOpenChanges(now = Date.now()): Record<SettleReason, number> {
  const rows = rawDb
    .prepare(
      `SELECT ch.id, ch.field, ch.old_value AS oldValue, ch.new_value AS newValue, ch.detected_at AS detectedAt, r.kind AS runKind
         FROM contact_changes ch
         LEFT JOIN sync_runs r ON r.id = ch.sync_run_id
        WHERE ch.dismissed_at IS NULL AND ch.acted_at IS NULL`
    )
    .all() as { id: number; field: string; oldValue: string | null; newValue: string | null; detectedAt: number; runKind: string | null }[];
  const cleared: Record<SettleReason, number[]> = { reworded: [], headline_title: [], expired: [] };
  for (const r of rows) {
    const reason = settleReason(r, now);
    if (reason) cleared[reason].push(r.id);
  }
  const ids = [...cleared.reworded, ...cleared.headline_title, ...cleared.expired];
  for (let i = 0; i < ids.length; i += 400) {
    db.update(contactChanges)
      .set({ dismissedAt: now, notifiedAt: now })
      .where(inArray(contactChanges.id, ids.slice(i, i + 400)))
      .run();
  }
  const counts = { reworded: cleared.reworded.length, headline_title: cleared.headline_title.length, expired: cleared.expired.length };
  if (ids.length > 0) {
    const before = settledTally();
    setSetting(SETTLED_KEY, {
      at: now,
      reworded: (before?.reworded ?? 0) + counts.reworded,
      headlineTitle: (before?.headlineTitle ?? 0) + counts.headline_title,
      expired: (before?.expired ?? 0) + counts.expired,
    } satisfies SettledTally);
  }
  return counts;
}

/**
 * Of these contacts, the ones whose job change belongs on Today outright:
 * people the owner knows, and people at a firm the owner follows.
 */
export function relevantChangeContacts(contactIds: number[]): Set<number> {
  const out = new Set<number>();
  const ids = [...new Set(contactIds)];
  if (ids.length === 0) return out;
  const tracked = trackedFirms();
  for (let i = 0; i < ids.length; i += 400) {
    const slice = ids.slice(i, i + 400);
    const marks = slice.map(() => "?").join(",");
    const rows = rawDb
      .prepare(
        `SELECT c.id, c.company, c.starred, c.cadence_days AS cadenceDays,
                EXISTS (SELECT 1 FROM interactions x WHERE x.contact_id = c.id) AS interacted,
                EXISTS (SELECT 1 FROM group_members m WHERE m.contact_id = c.id) AS grouped
           FROM contacts c WHERE c.id IN (${marks})`
      )
      .all(...slice) as { id: number; company: string | null; starred: number; cadenceDays: number | null; interacted: number; grouped: number }[];
    for (const r of rows) {
      if (
        isRelevantChange({
          everInteracted: r.interacted === 1,
          starred: r.starred === 1,
          onCadence: r.cadenceDays !== null,
          inGroup: r.grouped === 1,
          atTrackedFirm: tracked.has(r.company),
        })
      ) {
        out.add(r.id);
      }
    }
  }
  return out;
}

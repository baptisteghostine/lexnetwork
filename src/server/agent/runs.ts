import "server-only";

import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";

import { db } from "@/db/client";
import { agentCalls, contacts, syncRuns } from "@/db/schema";
import {
  mailQuery,
  resolveCursor,
  RUN_ABANDONED_AFTER_MS,
  runIsOverdue,
  type RunStatus,
} from "@/lib/agent/autopilot";
import { getSetting, ownerTimezone, setSetting } from "@/lib/settings";

// Unattended runs (SPEC §14, Phase 17). A run is one `sync_runs` row of
// kind `agent_run` — the same lifecycle every sync has: started, a cursor
// before and after, stats, a report. No new table.
//
// Who writes what: an agent only ever opens and closes run rows; the one
// setting here (`agent.autopilot`: on or off, and "read mail again from")
// is the owner's, changed from Settings. The cursor is not stored
// anywhere by itself — it is read off the last finished run, so a run
// that died half way has moved nothing.

export const RUN_KIND = "agent_run";
export const AUTOPILOT_KEY = "agent.autopilot";
/** The run tools; their own ledger rows are not what a run "changed". */
export const RUN_TOOLS = ["start_run", "finish_run"];

/** The ledger summary of the call that opened a run — how its ledger row is found again. */
export const startSummary = (runId: number) => `Started run ${runId}`;

export type AutopilotSetting = {
  enabled: boolean;
  enabledAt: number | null;
  readFrom: { at: number; setAt: number } | null;
};

export function readAutopilot(): AutopilotSetting {
  const stored = getSetting<Partial<AutopilotSetting>>(AUTOPILOT_KEY);
  const readFrom = stored?.readFrom;
  return {
    enabled: stored?.enabled === true,
    enabledAt: typeof stored?.enabledAt === "number" ? stored.enabledAt : null,
    readFrom:
      readFrom && typeof readFrom.at === "number" && typeof readFrom.setAt === "number"
        ? { at: readFrom.at, setAt: readFrom.setAt }
        : null,
  };
}

/** The owner's switch. Turning it on again restarts the "has it checked in" clock. */
export function setAutopilotEnabled(enabled: boolean, now = Date.now()): void {
  const current = readAutopilot();
  if (current.enabled === enabled) return;
  setSetting(AUTOPILOT_KEY, { ...current, enabled, enabledAt: enabled ? now : current.enabledAt });
}

/** The owner's "read mail again from": the next run starts there. */
export function setAutopilotReadFrom(at: number, now = Date.now()): { ok: true } | { ok: false; error: string } {
  if (!Number.isFinite(at) || at > now) return { ok: false, error: "Pick a date that is not in the future." };
  if (at < now - 366 * 24 * 60 * 60 * 1000) return { ok: false, error: "Pick a date within the last year." };
  setSetting(AUTOPILOT_KEY, { ...readAutopilot(), readFrom: { at, setAt: now } });
  return { ok: true };
}

type RunStats = {
  grantId: number | null;
  /** The newest ledger row when the run began: what it did comes after. */
  afterCallId: number;
  mailRead: number | null;
  changes: number;
  queued: number;
  problems: number;
  byTool: Record<string, number>;
};

type StoredNote = { text: string; contactId: number | null; contactCreatedAt: number | null; about?: string | null };
type RunReport = { summary: string; forOwner: StoredNote[] };

function parseJson<T>(text: string | null): T | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

const toMs = (text: string | null): number | null => {
  const n = text === null ? NaN : Number(text);
  return Number.isFinite(n) ? n : null;
};

function lastFinishedRun(): { id: number; cursorAfter: number | null; startedAt: number; finishedAt: number } | null {
  const row = db
    .select({ id: syncRuns.id, cursorAfter: syncRuns.cursorAfter, startedAt: syncRuns.startedAt, finishedAt: syncRuns.finishedAt })
    .from(syncRuns)
    .where(and(eq(syncRuns.kind, RUN_KIND), inArray(syncRuns.status, ["success", "partial"])))
    .orderBy(desc(syncRuns.finishedAt), desc(syncRuns.id))
    .get();
  if (!row || row.finishedAt === null) return null;
  return { id: row.id, cursorAfter: toMs(row.cursorAfter), startedAt: row.startedAt, finishedAt: row.finishedAt };
}

/** When a run last got through everything — a run that stopped early has reported, but not that. */
function lastCompleteRunAt(): number | null {
  return (
    db
      .select({ finishedAt: syncRuns.finishedAt })
      .from(syncRuns)
      .where(and(eq(syncRuns.kind, RUN_KIND), eq(syncRuns.status, "success")))
      .orderBy(desc(syncRuns.finishedAt), desc(syncRuns.id))
      .get()?.finishedAt ?? null
  );
}

/** Where the next run starts reading, and why. */
export function currentCursor(now: number): { cursor: number; from: "owner" | "run" | "default" } {
  const setting = readAutopilot();
  return resolveCursor({ ownerReadFrom: setting.readFrom, lastFinished: lastFinishedRun(), enabledAt: setting.enabledAt, now });
}

// ---------- start ----------

export type StartedRun = {
  runId: number;
  cursor: number;
  cursorFrom: "owner" | "run" | "default";
  mailQuery: string;
  /** A run that was opened and never closed — it was closed as failed just now. */
  interruptedRunId: number | null;
  previous: { status: RunStatus; finishedAt: number | null } | null;
};

/**
 * Open a run. Refused while the owner has runs switched off: that switch
 * is how they stop a scheduled task from Rolo's side, without having to
 * find it in Claude. A run left open by an earlier attempt is closed as
 * failed; its cursor never moved, so this one reads the same mail again
 * and the message keys make that harmless.
 */
export function startRun(now: number, grantId: number | null): { ok: true; run: StartedRun } | { ok: false; error: string } {
  if (!readAutopilot().enabled) {
    return {
      ok: false,
      error:
        "Unattended runs are switched off in Rolo (Settings → Claude connector). Stop here and change nothing; the owner turns them on when they want them.",
    };
  }
  const previousRow = db
    .select({ status: syncRuns.status, finishedAt: syncRuns.finishedAt })
    .from(syncRuns)
    .where(and(eq(syncRuns.kind, RUN_KIND), inArray(syncRuns.status, ["success", "partial"])))
    .orderBy(desc(syncRuns.finishedAt), desc(syncRuns.id))
    .get();
  const open = db
    .select({ id: syncRuns.id })
    .from(syncRuns)
    .where(and(eq(syncRuns.kind, RUN_KIND), eq(syncRuns.status, "running")))
    .orderBy(desc(syncRuns.id))
    .all();
  if (open.length > 0) {
    db.update(syncRuns)
      .set({ status: "failed", error: "Did not finish: a newer run started before it reported back.", finishedAt: now })
      .where(inArray(syncRuns.id, open.map((r) => r.id)))
      .run();
  }
  const { cursor, from } = currentCursor(now);
  const afterCallId = db.select({ id: sql<number | null>`max(${agentCalls.id})` }).from(agentCalls).get()?.id ?? 0;
  const stats: RunStats = { grantId, afterCallId, mailRead: null, changes: 0, queued: 0, problems: 0, byTool: {} };
  const runId = db
    .insert(syncRuns)
    .values({
      kind: RUN_KIND,
      status: "running",
      cursorBefore: String(cursor),
      statsJson: JSON.stringify(stats),
      startedAt: now,
    })
    .returning({ id: syncRuns.id })
    .get().id;
  return {
    ok: true,
    run: {
      runId,
      cursor,
      cursorFrom: from,
      mailQuery: mailQuery(cursor),
      interruptedRunId: open[0]?.id ?? null,
      // How it ended and when — not what it said. A run's summary is
      // agent text, possibly steered by a message it read; handing it to
      // the next run would give that text a way to carry itself forward.
      previous: previousRow ? { status: previousRow.status as RunStatus, finishedAt: previousRow.finishedAt } : null,
    },
  };
}

// ---------- finish ----------

/**
 * What the connector did since a run began, read off the ledger: Rolo's
 * own count, not the agent's account of itself. Counted by ledger row
 * rather than by clock, so two runs in the same moment stay apart.
 */
function countRunCalls(afterCallId: number, grantId: number | null): Pick<RunStats, "changes" | "queued" | "problems" | "byTool"> {
  const rows = db
    .select({
      tool: agentCalls.tool,
      status: agentCalls.status,
      writesJson: agentCalls.writesJson,
      undoneAt: agentCalls.undoneAt,
      grantId: agentCalls.grantId,
    })
    .from(agentCalls)
    .where(gt(agentCalls.id, afterCallId))
    .all()
    .filter((r) => !RUN_TOOLS.includes(r.tool) && (grantId === null || r.grantId === grantId));
  const out = { changes: 0, queued: 0, problems: 0, byTool: {} as Record<string, number> };
  for (const r of rows) {
    if (r.status === "queued") out.queued += 1;
    else if (r.status === "refused" || r.status === "error") out.problems += 1;
    else if (r.status === "success" && r.undoneAt === null && r.writesJson !== null && r.writesJson !== "[]") {
      out.changes += 1;
      out.byTool[r.tool] = (out.byTool[r.tool] ?? 0) + 1;
    }
  }
  return out;
}

export type FinishInput = {
  runId: number;
  outcome: "complete" | "stopped_early";
  /** Received time of the newest message the run went through. */
  readThrough: number | null;
  mailRead: number | null;
  /** Already cleaned by the caller. */
  summary: string;
  /** `about` names the message a line is about; such a line is reported once across runs. */
  forOwner: { text: string; contactId: number | null; about: string | null }[];
};

export type FinishedRun = {
  runId: number;
  status: RunStatus;
  cursor: number;
  alreadyFinished: boolean;
  /** `forOwner` lines left out because an earlier run already reported that message. */
  alreadyReported: number;
  stats: Omit<RunStats, "grantId" | "afterCallId">;
};

export function finishRun(input: FinishInput, now: number): { ok: true; run: FinishedRun } | { ok: false; error: string } {
  const row = db
    .select()
    .from(syncRuns)
    .where(and(eq(syncRuns.id, input.runId), eq(syncRuns.kind, RUN_KIND)))
    .get();
  if (!row) return { ok: false, error: `There is no run ${input.runId}. Use the runId start_run returned.` };
  const before = toMs(row.cursorBefore) ?? row.startedAt;
  const startedStats = parseJson<RunStats>(row.statsJson);
  if (row.status === "success" || row.status === "partial") {
    return {
      ok: true,
      run: {
        runId: row.id,
        status: row.status,
        cursor: toMs(row.cursorAfter) ?? before,
        alreadyFinished: true,
        alreadyReported: 0,
        stats: {
          mailRead: startedStats?.mailRead ?? null,
          changes: startedStats?.changes ?? 0,
          queued: startedStats?.queued ?? 0,
          problems: startedStats?.problems ?? 0,
          byTool: startedStats?.byTool ?? {},
        },
      },
    };
  }
  if (row.status !== "running") {
    return {
      ok: false,
      error:
        "That run is already closed: a newer one started before it reported. Nothing it wrote is lost, and the next run reads the same mail again; there is nothing to report for this one.",
    };
  }
  if (input.readThrough !== null && input.readThrough > now + 10 * 60 * 1000) {
    return { ok: false, error: "readThrough is in the future. Give the received time of the newest message you read." };
  }
  // Never backwards: a message from inside the overlap is older than the
  // cursor, and reading it again is not a reason to re-read a week.
  const cursor = Math.max(before, input.readThrough ?? before);
  // Every run re-reads the last hour of the one before, and writes are
  // recognised by their key. A line for the owner has no such guard
  // unless it names its message — then it is said once, not every run.
  const reported = reportedAbout(row.id);
  const forOwner: StoredNote[] = [];
  let alreadyReported = 0;
  for (const note of input.forOwner) {
    if (note.about !== null && (reported.has(note.about) || forOwner.some((n) => n.about === note.about && n.contactId === note.contactId))) {
      alreadyReported += 1;
      continue;
    }
    if (note.contactId === null) {
      forOwner.push({ text: note.text, contactId: null, contactCreatedAt: null, about: note.about });
      continue;
    }
    const who = db
      .select({ createdAt: contacts.createdAt })
      .from(contacts)
      .where(eq(contacts.id, note.contactId))
      .get();
    if (!who) return { ok: false, error: `forOwner names contact ${note.contactId}, which does not exist. Use an id from Rolo, or leave contactId out.` };
    // The id with the day the contact was created: ids are reused, and a
    // note about someone must not later point at a stranger.
    forOwner.push({ text: note.text, contactId: note.contactId, contactCreatedAt: who.createdAt, about: note.about });
  }
  const grantId = startedStats?.grantId ?? null;
  // What the run did is every ledger row after its own start_run row.
  // That row is the anchor rather than "the newest id when it began":
  // recording it may first prune old rows, and SQLite hands a pruned
  // newest id to the next insert.
  const anchor = db
    .select({ id: sql<number | null>`max(${agentCalls.id})` })
    .from(agentCalls)
    .where(and(eq(agentCalls.tool, "start_run"), eq(agentCalls.status, "success"), eq(agentCalls.summary, startSummary(row.id))))
    .get()?.id;
  const afterCallId = anchor ?? startedStats?.afterCallId ?? 0;
  const stats: RunStats = { grantId, afterCallId, mailRead: input.mailRead, ...countRunCalls(afterCallId, grantId) };
  const status: RunStatus = input.outcome === "complete" ? "success" : "partial";
  const report: RunReport = { summary: input.summary, forOwner };
  db.update(syncRuns)
    .set({
      status,
      cursorAfter: String(cursor),
      statsJson: JSON.stringify(stats),
      reportJson: JSON.stringify(report),
      error: null,
      finishedAt: now,
    })
    .where(eq(syncRuns.id, row.id))
    .run();
  return {
    ok: true,
    run: {
      runId: row.id,
      status,
      cursor,
      alreadyFinished: false,
      alreadyReported,
      stats: { mailRead: stats.mailRead, changes: stats.changes, queued: stats.queued, problems: stats.problems, byTool: stats.byTool },
    },
  };
}

/** The messages earlier runs already left a line about (the last sixty that reported). */
function reportedAbout(exceptRunId: number): Set<string> {
  const seen = new Set<string>();
  const earlier = db
    .select({ id: syncRuns.id, reportJson: syncRuns.reportJson })
    .from(syncRuns)
    .where(and(eq(syncRuns.kind, RUN_KIND), inArray(syncRuns.status, ["success", "partial"])))
    .orderBy(desc(syncRuns.id))
    .limit(60)
    .all();
  for (const run of earlier) {
    if (run.id === exceptRunId) continue;
    for (const note of parseJson<RunReport>(run.reportJson)?.forOwner ?? []) {
      if (typeof note.about === "string" && note.about) seen.add(note.about);
    }
  }
  return seen;
}

// ---------- reading runs back ----------

export type RunView = {
  id: number;
  /** `failed` also for a run still marked running long after it began. */
  status: RunStatus;
  startedAt: number;
  finishedAt: number | null;
  cursorBefore: number | null;
  cursorAfter: number | null;
  mailRead: number | null;
  changes: number;
  queued: number;
  problems: number;
  summary: string | null;
  forOwner: { text: string; contactId: number | null; contactName: string | null }[];
  error: string | null;
};

function toView(row: typeof syncRuns.$inferSelect, now: number): RunView {
  const stats = parseJson<RunStats>(row.statsJson);
  const report = parseJson<RunReport>(row.reportJson);
  const abandoned = row.status === "running" && now - row.startedAt > RUN_ABANDONED_AFTER_MS;
  const notes = report?.forOwner ?? [];
  const ids = notes.flatMap((n) => (n.contactId === null ? [] : [n.contactId]));
  const people = new Map(
    ids.length === 0
      ? []
      : db
          .select({ id: contacts.id, name: contacts.displayName, createdAt: contacts.createdAt })
          .from(contacts)
          .where(inArray(contacts.id, ids))
          .all()
          .map((c) => [c.id, c] as const)
  );
  return {
    id: row.id,
    status: abandoned ? "failed" : (row.status as RunStatus),
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    cursorBefore: toMs(row.cursorBefore),
    cursorAfter: toMs(row.cursorAfter),
    mailRead: stats?.mailRead ?? null,
    changes: stats?.changes ?? 0,
    queued: stats?.queued ?? 0,
    problems: stats?.problems ?? 0,
    summary: report?.summary ?? null,
    forOwner: notes.map((n) => {
      const who = n.contactId === null ? undefined : people.get(n.contactId);
      const same = who !== undefined && who.createdAt === n.contactCreatedAt;
      return { text: n.text, contactId: same ? who.id : null, contactName: same ? who.name : null };
    }),
    error: abandoned ? "Did not finish." : row.error,
  };
}

/** Runs, newest first. */
export function listRuns(limit: number, now: number): RunView[] {
  return db
    .select()
    .from(syncRuns)
    .where(eq(syncRuns.kind, RUN_KIND))
    .orderBy(desc(syncRuns.startedAt), desc(syncRuns.id))
    .limit(Math.min(Math.max(limit, 1), 50))
    .all()
    .map((r) => toView(r, now));
}

/**
 * Runs that reported back after `since` — the newest `limit` of them,
 * oldest first, with the true total. For the digest: when there are too
 * many, it is the old ones that go.
 */
export function runsFinishedSince(since: number, now: number, limit = 10): { runs: RunView[]; total: number } {
  const where = and(eq(syncRuns.kind, RUN_KIND), inArray(syncRuns.status, ["success", "partial"]), gt(syncRuns.finishedAt, since));
  const total = db.select({ n: sql<number>`count(*)` }).from(syncRuns).where(where).get()?.n ?? 0;
  const runs = db
    .select()
    .from(syncRuns)
    .where(where)
    .orderBy(desc(syncRuns.finishedAt), desc(syncRuns.id))
    .limit(Math.min(Math.max(limit, 1), 50))
    .all()
    .reverse()
    .map((r) => toView(r, now));
  return { runs, total };
}

export type AutopilotStatus = {
  enabled: boolean;
  /** Mail has been read through this moment. */
  cursor: number;
  cursorFrom: "owner" | "run" | "default";
  lastFinishedAt: number | null;
  /** When a run last got through everything. */
  lastCompleteAt: number | null;
  /** Switched on, and no run has got through everything for two working days. */
  overdue: boolean;
  /** When one last did, or when runs were switched on if none has. */
  quietSince: number | null;
  /** Runs have reported since then, but each stopped early. */
  stoppingEarly: boolean;
};

/** Read on every page for the banner: one settings row, and one indexed read only while runs are on. */
export function autopilotStatus(now: number): AutopilotStatus {
  const setting = readAutopilot();
  if (!setting.enabled) {
    const { cursor, from } = resolveCursor({ ownerReadFrom: setting.readFrom, lastFinished: null, enabledAt: setting.enabledAt, now });
    return { enabled: false, cursor, cursorFrom: from, lastFinishedAt: null, lastCompleteAt: null, overdue: false, quietSince: null, stoppingEarly: false };
  }
  const last = lastFinishedRun();
  const { cursor, from } = resolveCursor({ ownerReadFrom: setting.readFrom, lastFinished: last, enabledAt: setting.enabledAt, now });
  const lastFinishedAt = last?.finishedAt ?? null;
  // Counted from the last run that got through everything. A task whose
  // mail connector has stopped working reports "stopped early" twice a
  // day for ever; that is not the task being healthy.
  const lastCompleteAt = lastCompleteRunAt();
  const quietSince = Math.max(lastCompleteAt ?? 0, setting.enabledAt ?? 0) || null;
  return {
    enabled: true,
    cursor,
    cursorFrom: from,
    lastFinishedAt,
    lastCompleteAt,
    overdue: runIsOverdue({ enabled: true, enabledAt: setting.enabledAt, lastFinishedAt: lastCompleteAt, now, timezone: ownerTimezone() }),
    quietSince,
    stoppingEarly: lastFinishedAt !== null && quietSince !== null && lastFinishedAt > quietSince,
  };
}

// ---------- what the agent changed since a moment ----------

export type AgentChange = {
  id: number;
  tool: string;
  status: string;
  summary: string | null;
  contactName: string | null;
  createdAt: number;
  undone: boolean;
};

/**
 * Every ledger row since `since` that changed something or is waiting to:
 * the same rows the activity page lists (`listAgentActivity`) — the
 * newest `limit` of them, oldest first, with the true total. The
 * digest's "what Claude did" is exactly this.
 */
export function agentChangesSince(since: number, limit = 200): { rows: AgentChange[]; total: number } {
  const where = and(
    gt(agentCalls.createdAt, since),
    sql`(
      (${agentCalls.writesJson} IS NOT NULL AND ${agentCalls.writesJson} <> '[]')
      OR ${agentCalls.status} IN ('queued', 'rejected')
      OR (${agentCalls.tool} = 'undo_agent_action' AND ${agentCalls.status} = 'success')
    )`
  );
  const total = db.select({ n: sql<number>`count(*)` }).from(agentCalls).where(where).get()?.n ?? 0;
  const rows = db
    .select({
      id: agentCalls.id,
      tool: agentCalls.tool,
      status: agentCalls.status,
      summary: agentCalls.summary,
      contactName: contacts.displayName,
      createdAt: agentCalls.createdAt,
      undoneAt: agentCalls.undoneAt,
    })
    .from(agentCalls)
    .leftJoin(contacts, eq(contacts.id, agentCalls.contactId))
    .where(where)
    .orderBy(desc(agentCalls.createdAt), desc(agentCalls.id))
    .limit(Math.min(Math.max(limit, 1), 500))
    .all()
    .reverse()
    .map(({ undoneAt, ...r }) => ({ ...r, undone: undoneAt !== null }));
  return { rows, total };
}

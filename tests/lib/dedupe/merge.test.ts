import fs from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";

import {
  defaultDecisions,
  mergeContacts,
  undoMerge,
} from "@/lib/dedupe/merge";

// The merge engine's contract is "repoints everything against the real
// schema and undoes byte-identically", so these tests run it on an
// in-memory DB built from the actual checked-in migrations (same pattern
// as the filter-compiler suite).

const MIGRATIONS_DIR = path.join(__dirname, "../../../src/db/migrations");
const NOW = Date.UTC(2026, 7, 13, 12);

let db: Database.Database;
let ids: { winner: number; loser: number; tagShared: number; tagLoser: number; group: number; other: number };

function migrate(target: Database.Database): void {
  const journal = JSON.parse(
    fs.readFileSync(path.join(MIGRATIONS_DIR, "meta/_journal.json"), "utf8")
  ) as { entries: { tag: string }[] };
  for (const entry of journal.entries) {
    const sqlText = fs.readFileSync(
      path.join(MIGRATIONS_DIR, `${entry.tag}.sql`),
      "utf8"
    );
    for (const stmt of sqlText.split("--> statement-breakpoint")) {
      if (stmt.trim()) target.exec(stmt);
    }
  }
}

function insertContact(over: Record<string, unknown>): number {
  const base = {
    first_name: null,
    last_name: null,
    display_name: "x",
    title: null,
    company: null,
    location: null,
    bio: null,
    description_md: null,
    starred: 0,
    created_at: NOW,
    updated_at: NOW,
    ...over,
  };
  const cols = Object.keys(base);
  return Number(
    db
      .prepare(
        `INSERT INTO contacts (${cols.join(",")}) VALUES (${cols.map((c) => `@${c}`).join(",")})`
      )
      .run(base).lastInsertRowid
  );
}

function count(sql: string, ...params: unknown[]): number {
  return (db.prepare(sql).get(...params) as { n: number }).n;
}

beforeEach(() => {
  db = new Database(":memory:");
  migrate(db);
  db.pragma("foreign_keys = ON");

  const winner = insertContact({
    first_name: "Katherine",
    last_name: "Johnson",
    display_name: "Katherine Johnson",
    company: "NASA",
    starred: 0,
  });
  const loser = insertContact({
    first_name: "Kate",
    last_name: "Johnson",
    display_name: "Kate Johnson",
    title: "Research Mathematician",
    company: "NACA",
    starred: 1,
    cadence_days: 30,
    cadence_assigned_at: NOW - 10_000,
  });
  const other = insertContact({ display_name: "Third Person" });

  const email = db.prepare(
    `INSERT INTO contact_emails (contact_id, email, email_normalized, priority, source, created_at)
     VALUES (?, ?, ?, ?, 'user', ?)`
  );
  email.run(winner, "kj@nasa.gov", "kj@nasa.gov", 0, NOW);
  email.run(loser, "kj@nasa.gov", "kj@nasa.gov", 0, NOW); // conflict — dropped
  email.run(loser, "kate@naca.gov", "kate@naca.gov", 1, NOW); // moves

  db.prepare(
    `INSERT INTO interactions (contact_id, kind, occurred_at, source, counts_for_touch, created_at)
     VALUES (?, 'manual', ?, 'user', 1, ?)`
  ).run(loser, NOW - 5_000, NOW);
  db.prepare(
    `INSERT INTO notes (contact_id, body_md, counts_for_touch, created_at, updated_at)
     VALUES (?, 'met at conference', 0, ?, ?)`
  ).run(loser, NOW, NOW);

  const tagShared = Number(
    db
      .prepare("INSERT INTO tags (name, color, created_at) VALUES ('vip','red',?)")
      .run(NOW).lastInsertRowid
  );
  const tagLoser = Number(
    db
      .prepare("INSERT INTO tags (name, color, created_at) VALUES ('math','blue',?)")
      .run(NOW).lastInsertRowid
  );
  const ct = db.prepare(
    "INSERT INTO contact_tags (contact_id, tag_id, created_at) VALUES (?,?,?)"
  );
  ct.run(winner, tagShared, NOW);
  ct.run(loser, tagShared, NOW); // conflict — dropped
  ct.run(loser, tagLoser, NOW); // moves

  const group = Number(
    db
      .prepare("INSERT INTO groups (name, created_at) VALUES ('scientists',?)")
      .run(NOW).lastInsertRowid
  );
  db.prepare(
    "INSERT INTO group_members (group_id, contact_id, created_at) VALUES (?,?,?)"
  ).run(group, loser, NOW);

  db.prepare(
    `INSERT INTO contact_relationships (contact_a_id, contact_b_id, label, directed, created_at)
     VALUES (?,?,?,0,?)`
  ).run(Math.min(loser, other), Math.max(loser, other), "colleague", NOW);

  db.prepare(
    `INSERT INTO duplicate_candidates (contact_a_id, contact_b_id, score, reasons_json, status, created_at)
     VALUES (?,?,?,?, 'open', ?)`
  ).run(
    Math.min(winner, loser),
    Math.max(winner, loser),
    0.85,
    '["jw:1.00"]',
    NOW
  );

  ids = { winner, loser, tagShared, tagLoser, group, other };
});

function loserRow(): Record<string, unknown> | undefined {
  return db.prepare("SELECT * FROM contacts WHERE id = ?").get(ids.loser) as
    | Record<string, unknown>
    | undefined;
}

describe("mergeContacts", () => {
  it("repoints every timeline item and the loser's id is gone", () => {
    mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW });

    expect(loserRow()).toBeUndefined();
    expect(
      count("SELECT COUNT(*) n FROM interactions WHERE contact_id = ?", ids.winner)
    ).toBe(1);
    expect(
      count("SELECT COUNT(*) n FROM notes WHERE contact_id = ?", ids.winner)
    ).toBe(1);
    expect(
      count("SELECT COUNT(*) n FROM interactions WHERE contact_id = ?", ids.loser)
    ).toBe(0);
  });

  it("unions multi-value fields, dropping exact duplicates", () => {
    mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW });
    const emails = db
      .prepare(
        "SELECT email_normalized FROM contact_emails WHERE contact_id = ? ORDER BY email_normalized"
      )
      .all(ids.winner) as { email_normalized: string }[];
    expect(emails.map((e) => e.email_normalized)).toEqual([
      "kate@naca.gov",
      "kj@nasa.gov",
    ]);
    const tags = db
      .prepare("SELECT tag_id FROM contact_tags WHERE contact_id = ? ORDER BY tag_id")
      .all(ids.winner) as { tag_id: number }[];
    expect(tags.map((t) => t.tag_id).sort()).toEqual(
      [ids.tagShared, ids.tagLoser].sort()
    );
  });

  it("defaults: winner's non-empty fields win, empty ones adopt the loser's", () => {
    const winner = db.prepare("SELECT * FROM contacts WHERE id=?").get(ids.winner) as Record<string, unknown>;
    const loser = loserRow()!;
    const d = defaultDecisions(winner, loser);
    expect(d.company).toBe("winner");
    expect(d.title).toBe("loser"); // winner has no title
    expect(d.cadence).toBe("loser"); // winner has no cadence

    mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW });
    const after = db.prepare("SELECT * FROM contacts WHERE id=?").get(ids.winner) as Record<string, unknown>;
    expect(after.company).toBe("NASA");
    expect(after.title).toBe("Research Mathematician");
    expect(after.cadence_days).toBe(30);
    expect(after.starred).toBe(1); // star survives from either side
  });

  it("honours explicit decisions over defaults", () => {
    mergeContacts(db, {
      winnerId: ids.winner,
      loserId: ids.loser,
      decisions: { company: "loser" },
      now: NOW,
    });
    const after = db.prepare("SELECT company FROM contacts WHERE id=?").get(ids.winner) as { company: string };
    expect(after.company).toBe("NACA");
  });

  it("repoints relationships to the winner, canonicalized", () => {
    mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW });
    const rel = db
      .prepare("SELECT * FROM contact_relationships")
      .all() as Record<string, unknown>[];
    expect(rel).toHaveLength(1);
    const [a, b] = [rel[0].contact_a_id, rel[0].contact_b_id];
    expect([a, b]).toEqual([
      Math.min(ids.winner, ids.other),
      Math.max(ids.winner, ids.other),
    ]);
  });

  it("recomputes the winner's derived columns from the merged timeline", () => {
    mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW });
    const after = db
      .prepare("SELECT last_interaction_at, next_touch_at FROM contacts WHERE id=?")
      .get(ids.winner) as { last_interaction_at: number; next_touch_at: number };
    expect(after.last_interaction_at).toBe(NOW - 5_000);
    // Cadence adopted from loser (30d) — due 30 days after last interaction.
    expect(after.next_touch_at).toBe(NOW - 5_000 + 30 * 86_400_000);
  });
});

describe("undoMerge", () => {
  it("restores both contacts byte-identical on profile fields and repoints back", () => {
    const winnerBefore = db.prepare("SELECT * FROM contacts WHERE id=?").get(ids.winner) as Record<string, unknown>;
    const loserBefore = loserRow()!;

    const { logId } = mergeContacts(db, {
      winnerId: ids.winner,
      loserId: ids.loser,
      now: NOW,
    });
    const result = undoMerge(db, logId, NOW + 1000);
    expect(result).toEqual({ ok: true, restoredContactId: ids.loser });

    const PROFILE = [
      "first_name",
      "last_name",
      "title",
      "company",
      "location",
      "bio",
      "description_md",
      "birthday_month",
      "birthday_day",
      "birthday_year",
      "photo_path",
      "starred",
      "cadence_days",
      "cadence_assigned_at",
      "display_name",
    ];
    const winnerAfter = db.prepare("SELECT * FROM contacts WHERE id=?").get(ids.winner) as Record<string, unknown>;
    const loserAfter = loserRow()!;
    for (const col of PROFILE) {
      expect(winnerAfter[col]).toEqual(winnerBefore[col]);
      expect(loserAfter[col]).toEqual(loserBefore[col]);
    }

    // Children back where they were.
    expect(
      count("SELECT COUNT(*) n FROM interactions WHERE contact_id=?", ids.loser)
    ).toBe(1);
    expect(
      count("SELECT COUNT(*) n FROM interactions WHERE contact_id=?", ids.winner)
    ).toBe(0);
    expect(
      count("SELECT COUNT(*) n FROM contact_emails WHERE contact_id=?", ids.loser)
    ).toBe(2);
    expect(
      count("SELECT COUNT(*) n FROM contact_tags WHERE contact_id=?", ids.loser)
    ).toBe(2);
    expect(
      count("SELECT COUNT(*) n FROM contact_tags WHERE contact_id=? AND tag_id=?", ids.winner, ids.tagLoser)
    ).toBe(0);
    expect(
      count("SELECT COUNT(*) n FROM group_members WHERE contact_id=?", ids.loser)
    ).toBe(1);
    // The open duplicate pair is back in the queue.
    expect(
      count(
        "SELECT COUNT(*) n FROM duplicate_candidates WHERE status='open' AND contact_a_id=? AND contact_b_id=?",
        Math.min(ids.winner, ids.loser),
        Math.max(ids.winner, ids.loser)
      )
    ).toBe(1);
    // Relationship points at the loser again.
    const rel = db.prepare("SELECT * FROM contact_relationships").all() as Record<string, unknown>[];
    expect(rel).toHaveLength(1);
    expect([rel[0].contact_a_id, rel[0].contact_b_id]).toContain(ids.loser);
  });

  it("refuses after a conflicting edit to the merged contact, with an explanation", () => {
    const { logId } = mergeContacts(db, {
      winnerId: ids.winner,
      loserId: ids.loser,
      now: NOW,
    });
    db.prepare("UPDATE contacts SET company='Retired' WHERE id=?").run(ids.winner);

    const result = undoMerge(db, logId, NOW + 1000);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("company");
    // Nothing was touched.
    expect(loserRow()).toBeUndefined();
  });

  it("does not block undo on new activity (interactions are not edits)", () => {
    const { logId } = mergeContacts(db, {
      winnerId: ids.winner,
      loserId: ids.loser,
      now: NOW,
    });
    db.prepare(
      `INSERT INTO interactions (contact_id, kind, occurred_at, source, counts_for_touch, created_at)
       VALUES (?, 'manual', ?, 'user', 1, ?)`
    ).run(ids.winner, NOW + 500, NOW + 500);

    expect(undoMerge(db, logId, NOW + 1000)).toEqual({ ok: true, restoredContactId: ids.loser });
    // The new interaction stays with the winner.
    expect(
      count("SELECT COUNT(*) n FROM interactions WHERE contact_id=?", ids.winner)
    ).toBe(1);
  });

  it("refuses a second undo of the same merge", () => {
    const { logId } = mergeContacts(db, {
      winnerId: ids.winner,
      loserId: ids.loser,
      now: NOW,
    });
    expect(undoMerge(db, logId, NOW + 1000).ok).toBe(true);
    const again = undoMerge(db, logId, NOW + 2000);
    expect(again.ok).toBe(false);
  });
});

describe("merge — dismissal memory transfer", () => {
  it("a dismissal involving the loser survives as (winner, other)", () => {
    const [a, b] =
      ids.loser < ids.other ? [ids.loser, ids.other] : [ids.other, ids.loser];
    db.prepare(
      `INSERT INTO duplicate_candidates (contact_a_id, contact_b_id, score, reasons_json, status, created_at, resolved_at)
       VALUES (?, ?, 0.9, '["jw:0.93"]', 'dismissed', ?, ?)`
    ).run(a, b, NOW, NOW);

    mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW });

    const [wa, wb] =
      ids.winner < ids.other
        ? [ids.winner, ids.other]
        : [ids.other, ids.winner];
    const row = db
      .prepare(
        "SELECT status FROM duplicate_candidates WHERE contact_a_id = ? AND contact_b_id = ?"
      )
      .get(wa, wb) as { status: string } | undefined;
    expect(row?.status).toBe("dismissed");
  });
});

describe("undo — deleted referents", () => {
  it("undo succeeds when a tag assigned to the loser was deleted post-merge", () => {
    const { logId } = mergeContacts(db, {
      winnerId: ids.winner,
      loserId: ids.loser,
      now: NOW,
    });
    // Owner deletes the loser-only tag after the merge.
    db.prepare("DELETE FROM tags WHERE id = ?").run(ids.tagLoser);

    const result = undoMerge(db, logId, NOW + 1000);
    expect(result.ok).toBe(true);
    // The loser is back; the orphaned tag assignment is skipped, not fatal.
    expect(count("SELECT count(*) n FROM contacts WHERE id = ?", ids.loser)).toBe(1);
    expect(
      count(
        "SELECT count(*) n FROM contact_tags WHERE contact_id = ? AND tag_id = ?",
        ids.loser,
        ids.tagLoser
      )
    ).toBe(0);
  });
});

describe("mentions after a merge", () => {
  it("a counting note that @-mentioned the loser still counts as a touch for the winner", () => {
    // Written on the third person's profile, mentioning the loser (SPEC §3).
    const noteAt = NOW - 1_000;
    const noteId = Number(
      db
        .prepare(
          `INSERT INTO notes (contact_id, body_md, counts_for_touch, created_at, updated_at)
           VALUES (?, 'coffee with @Kate', 1, ?, ?)`
        )
        .run(ids.other, noteAt, noteAt).lastInsertRowid
    );
    db.prepare("INSERT INTO note_mentions (note_id, contact_id) VALUES (?, ?)").run(noteId, ids.loser);

    mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW });

    const winner = db
      .prepare("SELECT last_interaction_at FROM contacts WHERE id = ?")
      .get(ids.winner) as { last_interaction_at: number | null };
    // The loser's own manual interaction was at NOW - 5000; the mention is newer.
    expect(winner.last_interaction_at).toBe(noteAt);
    expect(count("SELECT count(*) AS n FROM note_mentions WHERE contact_id = ?", ids.winner)).toBe(1);
  });
});

describe("AI annotations after a merge", () => {
  it("the loser's profile card is removed with the loser", () => {
    db.prepare(
      "INSERT INTO ai_annotations (kind, subject_id, payload_json, model, created_at, updated_at) VALUES ('contact_profile', ?, '{}', 'fake', ?, ?)"
    ).run(ids.loser, NOW, NOW);
    mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW });
    expect(count("SELECT count(*) AS n FROM ai_annotations WHERE subject_id = ?", ids.loser)).toBe(0);
  });
});

// SPEC §15: a linked WhatsApp chat belongs to the person, so it follows a merge.
describe("merging a contact that has a WhatsApp chat linked", () => {
  function linkChat(contactId: number, waId: string): number {
    const linkId = Number(
      db
        .prepare("INSERT INTO whatsapp_links (contact_id, wa_id, saved_name, sync_enabled, summary_md, created_at, updated_at) VALUES (?, ?, 'John', 1, 'A summary.', ?, ?)")
        .run(contactId, waId, NOW, NOW).lastInsertRowid
    );
    db.prepare("INSERT INTO whatsapp_messages (link_id, message_key, direction, sent_at, kind, body, source, created_at) VALUES (?, 'k1', 'outbound', ?, 'text', 'See you Thursday', 'export', ?)").run(linkId, NOW - 1000, NOW);
    db.prepare("INSERT INTO interactions (contact_id, kind, direction, occurred_at, title, source, source_key, counts_for_touch, created_at) VALUES (?, 'message', 'outbound', ?, 'WhatsApp · 1 message sent', 'whatsapp', 'wa-day:2026-08-13', 1, ?)").run(contactId, NOW - 1000, NOW);
    return linkId;
  }
  const chats = () => db.prepare("SELECT l.contact_id AS contactId, l.wa_id AS waId, (SELECT count(*) FROM whatsapp_messages m WHERE m.link_id = l.id) AS messages FROM whatsapp_links l ORDER BY l.id").all();

  it("the chat, its messages and its timeline rows move to the winner, and undo sends them back", () => {
    linkChat(ids.loser, "447911123456");
    const { logId } = mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW });
    expect(chats()).toEqual([{ contactId: ids.winner, waId: "447911123456", messages: 1 }]);
    expect(db.prepare("SELECT contact_id FROM interactions WHERE source = 'whatsapp'").all()).toEqual([{ contact_id: ids.winner }]);
    expect(undoMerge(db, logId, NOW + 1000)).toMatchObject({ ok: true });
    expect(chats()).toEqual([{ contactId: ids.loser, waId: "447911123456", messages: 1 }]);
    expect(db.prepare("SELECT contact_id FROM interactions WHERE source = 'whatsapp'").all()).toEqual([{ contact_id: ids.loser }]);
  });

  it("is refused when both have a chat — one would lose its messages", () => {
    linkChat(ids.winner, "447911123456");
    linkChat(ids.loser, "33612345678");
    expect(() => mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW })).toThrow(/Both contacts have a WhatsApp chat linked/);
    expect(chats()).toEqual([
      { contactId: ids.winner, waId: "447911123456", messages: 1 },
      { contactId: ids.loser, waId: "33612345678", messages: 1 },
    ]);
    expect(db.prepare("SELECT count(*) AS n FROM contacts WHERE id IN (?, ?)").get(ids.winner, ids.loser)).toEqual({ n: 2 });
  });
});

// Pre-launch audit, I4: tables added after the merge engine was written.
describe("what a merge must not lose", () => {
  function seedNewerTables(): { suggestion: number; call: number; lead: number } {
    const suggestion = Number(
      db
        .prepare(
          `INSERT INTO ai_suggestions (kind, contact_id, payload_json, status, created_at)
           VALUES ('tag', ?, '{"tagName":"mathematician"}', 'pending', ?)`
        )
        .run(ids.loser, NOW).lastInsertRowid
    );
    const call = Number(
      db
        .prepare(
          `INSERT INTO agent_calls (tool, args_json, status, summary, contact_id, created_at)
           VALUES ('log_interaction', '{}', 'success', 'Logged an email to Kate Johnson', ?, ?)`
        )
        .run(ids.loser, NOW).lastInsertRowid
    );
    const lead = Number(
      db
        .prepare(
          `INSERT INTO contact_suggestions (email_normalized, email, source, first_seen_at, last_seen_at, contact_id, created_at, updated_at)
           VALUES ('kate@naca.gov', 'kate@naca.gov', 'gmail', ?, ?, ?, ?, ?)`
        )
        .run(NOW, NOW, ids.loser, NOW, NOW).lastInsertRowid
    );
    return { suggestion, call, lead };
  }
  const owner = (table: string, id: number) =>
    (db.prepare(`SELECT contact_id FROM ${table} WHERE id = ?`).get(id) as { contact_id: number | null } | undefined)
      ?.contact_id;

  it("a waiting tag suggestion, an agent's call and an answered 'someone to add' follow the person — and go back on undo", () => {
    const seeded = seedNewerTables();
    const { logId } = mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW });
    // Before the fix: the suggestion was deleted, the other two blanked —
    // and the answered lead reopened for someone who is now a contact.
    expect(owner("ai_suggestions", seeded.suggestion)).toBe(ids.winner);
    expect(owner("agent_calls", seeded.call)).toBe(ids.winner);
    expect(owner("contact_suggestions", seeded.lead)).toBe(ids.winner);

    expect(undoMerge(db, logId, NOW + 1000)).toEqual({ ok: true, restoredContactId: ids.loser });
    expect(owner("ai_suggestions", seeded.suggestion)).toBe(ids.loser);
    expect(owner("agent_calls", seeded.call)).toBe(ids.loser);
    expect(owner("contact_suggestions", seeded.lead)).toBe(ids.loser);
  });

  it("undo brings back the loser's profile card, unless a newer one was written", () => {
    db.prepare(
      "INSERT INTO ai_annotations (kind, subject_id, payload_json, model, created_at, updated_at) VALUES ('contact_profile', ?, '{\"summary\":\"Kate\"}', 'fake', ?, ?)"
    ).run(ids.loser, NOW, NOW);
    const { logId } = mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW });
    expect(undoMerge(db, logId, NOW + 1000).ok).toBe(true);
    expect(
      db.prepare("SELECT payload_json FROM ai_annotations WHERE kind = 'contact_profile' AND subject_id = ?").get(ids.loser)
    ).toEqual({ payload_json: '{"summary":"Kate"}' });
  });

  it("undo gives the winner back only what the merge changed", () => {
    const { logId } = mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW });
    // The merge filled the title and the rhythm from the loser and carried its star.
    expect(db.prepare("SELECT title, starred FROM contacts WHERE id = ?").get(ids.winner)).toEqual({
      title: "Research Mathematician",
      starred: 1,
    });
    // Since then the owner archived the merged contact — nothing the merge touched.
    db.prepare("UPDATE contacts SET archived_at = ? WHERE id = ?").run(NOW + 500, ids.winner);
    expect(undoMerge(db, logId, NOW + 1000).ok).toBe(true);
    const winner = db.prepare("SELECT title, starred, archived_at, cadence_days FROM contacts WHERE id = ?").get(ids.winner);
    // Before the fix the whole pre-merge row was written back, un-archiving them.
    expect(winner).toEqual({ title: null, starred: 0, archived_at: NOW + 500, cadence_days: null });
  });

  it("says in plain words why an undo is no longer possible", () => {
    const { logId } = mergeContacts(db, { winnerId: ids.winner, loserId: ids.loser, now: NOW });
    db.prepare("UPDATE contacts SET first_name = 'Kathy', last_name = 'J', company = 'Langley' WHERE id = ?").run(ids.winner);
    const result = undoMerge(db, logId, NOW + 1000);
    expect(result).toEqual({
      ok: false,
      reason:
        "Katherine Johnson was edited after the merge (name, company). Undoing would throw those edits away, so it is no longer possible.",
    });
  });
});

// Pre-launch audit, I5: no table uses AUTOINCREMENT, so the id of a merged-
// away contact — usually the newest, just imported — goes to the next
// contact created. Undo used to refuse from then on.
describe("undo after the loser's id was handed to someone else", () => {
  it("brings the person back under a new id, with everything of theirs, and leaves the newcomer alone", () => {
    const dup = insertContact({ first_name: "Kat", last_name: "Johnson", display_name: "Kat Johnson", title: "Computer" });
    const mail = db.prepare(
      `INSERT INTO contact_emails (contact_id, email, email_normalized, priority, source, created_at) VALUES (?, ?, ?, ?, 'csv', ?)`
    );
    mail.run(dup, "kat@home.test", "kat@home.test", 0, NOW); // moves
    const clash = Number(mail.run(dup, "KJ@nasa.gov", "kj@nasa.gov", 1, NOW).lastInsertRowid); // the winner has it: deleted with the loser
    const talk = Number(
      db
        .prepare(
          `INSERT INTO interactions (contact_id, kind, occurred_at, source, counts_for_touch, created_at) VALUES (?, 'manual', ?, 'user', 1, ?)`
        )
        .run(dup, NOW - 1000, NOW).lastInsertRowid
    );
    db.prepare("INSERT INTO contact_tags (contact_id, tag_id, created_at) VALUES (?,?,?)").run(dup, ids.tagLoser, NOW);
    db.prepare(
      "INSERT INTO contact_relationships (contact_a_id, contact_b_id, label, directed, created_at) VALUES (?,?,?,0,?)"
    ).run(ids.other, dup, "friend", NOW);
    db.prepare(
      "INSERT INTO contact_relationships (contact_a_id, contact_b_id, label, directed, created_at) VALUES (?,?,?,1,?)"
    ).run(dup, ids.other, "introduced_by", NOW);
    db.prepare(
      "INSERT INTO duplicate_candidates (contact_a_id, contact_b_id, score, reasons_json, status, created_at) VALUES (?,?,?,?, 'open', ?)"
    ).run(ids.winner, dup, 0.9, '["email_match"]', NOW);

    const { logId } = mergeContacts(db, { winnerId: ids.winner, loserId: dup, now: NOW });

    // Someone new is added and gets the freed ids.
    const stranger = insertContact({ first_name: "Zed", display_name: "Zed Newcomer" });
    expect(stranger).toBe(dup);
    expect(Number(mail.run(stranger, "zed@else.test", "zed@else.test", 0, NOW).lastInsertRowid)).toBe(clash);

    const result = undoMerge(db, logId, NOW + 1000);
    expect(result.ok).toBe(true);
    const back = (result as { restoredContactId: number }).restoredContactId;
    expect(back).not.toBe(dup);
    expect(db.prepare("SELECT display_name, title FROM contacts WHERE id = ?").get(back)).toEqual({
      display_name: "Kat Johnson",
      title: "Computer",
    });
    expect(
      (db.prepare("SELECT email FROM contact_emails WHERE contact_id = ? ORDER BY priority").all(back) as { email: string }[]).map((r) => r.email)
    ).toEqual(["kat@home.test", "KJ@nasa.gov"]);
    expect(db.prepare("SELECT contact_id FROM interactions WHERE id = ?").get(talk)).toEqual({ contact_id: back });
    expect(count("SELECT count(*) AS n FROM contact_tags WHERE contact_id = ? AND tag_id = ?", back, ids.tagLoser)).toBe(1);
    // An undirected pair is stored smaller id first; a directed one keeps its direction.
    expect(
      db.prepare("SELECT contact_a_id AS a, contact_b_id AS b, label FROM contact_relationships WHERE label IN ('friend','introduced_by') ORDER BY label").all()
    ).toEqual([
      { a: ids.other, b: back, label: "friend" },
      { a: back, b: ids.other, label: "introduced_by" },
    ]);
    expect(count("SELECT count(*) AS n FROM duplicate_candidates WHERE contact_a_id = ? AND contact_b_id = ?", ids.winner, back)).toBe(1);

    // The newcomer has exactly what they had.
    expect(db.prepare("SELECT display_name FROM contacts WHERE id = ?").get(stranger)).toEqual({ display_name: "Zed Newcomer" });
    expect(db.prepare("SELECT email FROM contact_emails WHERE contact_id = ?").all(stranger)).toEqual([{ email: "zed@else.test" }]);
    expect(count("SELECT count(*) AS n FROM interactions WHERE contact_id = ?", stranger)).toBe(0);
    expect(count("SELECT count(*) AS n FROM contact_tags WHERE contact_id = ?", stranger)).toBe(0);
    expect(count("SELECT count(*) AS n FROM contact_relationships WHERE contact_a_id = ? OR contact_b_id = ?", stranger, stranger)).toBe(0);
    // And the winner no longer carries the loser's things.
    expect(count("SELECT count(*) AS n FROM contact_emails WHERE contact_id = ? AND email_normalized = 'kat@home.test'", ids.winner)).toBe(0);
  });
});

import "server-only";

import { and, eq, isNotNull, like } from "drizzle-orm";
import { revalidatePath } from "next/cache";

import { db } from "@/db/client";
import { contacts, groups, noteMentions, notes } from "@/db/schema";
import { recomputeContact } from "@/lib/cadence/recompute";
import { parseMentions, unlinkMention } from "@/lib/notes/mentions";

// Shared by the note server actions and the autosave route: mention rows
// are always derived from the body, and a counting note counts for its
// own contact and everyone it @-mentions (SPEC §3, 2026-09-22), so every
// write that can change either has to recompute all of them.

/** Resync note_mentions rows from the body. Call inside a transaction. */
export function syncNoteMentions(noteId: number, bodyMd: string): void {
  db.delete(noteMentions).where(eq(noteMentions.noteId, noteId)).run();
  for (const m of parseMentions(bodyMd)) {
    // A mention of someone or something that no longer exists is just
    // text. Inserting it failed the foreign key, and with it every later
    // save of the note — "save failed" for ever, typing lost.
    const exists =
      m.kind === "contact"
        ? db.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, m.id)).get()
        : db.select({ id: groups.id }).from(groups).where(eq(groups.id, m.id)).get();
    if (!exists) continue;
    db.insert(noteMentions)
      .values({
        noteId,
        contactId: m.kind === "contact" ? m.id : null,
        groupId: m.kind === "group" ? m.id : null,
      })
      .onConflictDoNothing()
      .run();
  }
}

export function mentionedContactIds(noteId: number): number[] {
  return db
    .select({ contactId: noteMentions.contactId })
    .from(noteMentions)
    .where(and(eq(noteMentions.noteId, noteId), isNotNull(noteMentions.contactId)))
    .all()
    .map((r) => r.contactId as number);
}

/** Recompute cadence columns and refresh the profile for each distinct contact. */
export function recomputeNoteContacts(ids: Iterable<number | null>): void {
  for (const id of new Set(ids)) {
    if (id === null) continue;
    recomputeContact(id);
    revalidatePath(`/contacts/${id}`);
  }
}

/**
 * Before a contact or a group is deleted: every note that mentions it has
 * the mention turned back into plain words, and its mention rows rebuilt.
 * The id is about to be free, and the next contact to be given it must
 * not inherit the mentions. Call inside the delete's transaction, before
 * the row goes.
 */
export function unlinkMentionsOf(kind: "contact" | "group", id: number): void {
  const affected = db
    .select({ id: notes.id, bodyMd: notes.bodyMd })
    .from(notes)
    .where(like(notes.bodyMd, `%mention://${kind}/${id})%`))
    .all();
  for (const note of affected) {
    const body = unlinkMention(note.bodyMd, kind, id);
    if (body === note.bodyMd) continue;
    db.update(notes).set({ bodyMd: body }).where(eq(notes.id, note.id)).run();
    syncNoteMentions(note.id, body);
  }
}

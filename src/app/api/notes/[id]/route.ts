import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/db/client";
import { notes } from "@/db/schema";
import { isAuthenticated } from "@/lib/auth";
import {
  mentionedContactIds,
  recomputeNoteContacts,
  syncNoteMentions,
} from "@/server/note-sync";
import { declaresOversizeBody, isCrossSiteRequest } from "@/lib/auth/request-guard";
import { bodyVersion } from "@/lib/notes/format";

const saveInput = z.object({
  bodyMd: z.string().max(200_000),
  // The fingerprint (`bodyVersion`) of the text the editor last knew to
  // be saved. When the stored text is a different one, someone else —
  // another tab, the phone — saved since.
  baseVersion: z.string().max(40).optional(),
});

// Autosave endpoint — called from the editor's debounce and (with
// fetch keepalive) from beforeunload, which server actions can't serve.
export async function PUT(
  req: NextRequest,
  ctx: RouteContext<"/api/notes/[id]">
) {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { id } = await ctx.params;
  const noteId = Number(id);
  const note = db.select().from(notes).where(eq(notes.id, noteId)).get();
  if (!note) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  // A page on another origin must not be able to post here with the
  // owner's cookie, and nothing is buffered that already says it is too big.
  if (isCrossSiteRequest(req.headers)) {
    return NextResponse.json({ error: "cross-site request refused" }, { status: 403 });
  }
  if (declaresOversizeBody(req.headers, 2 * 1024 * 1024)) {
    return NextResponse.json({ error: "note too large" }, { status: 413 });
  }
  const parsed = saveInput.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "bad body" }, { status: 400 });
  }

  const bodyMd = parsed.data.bodyMd;
  // Two windows on the same note used to overwrite each other in turn,
  // each autosave silently undoing the other's paragraph. The second one
  // to save is now told, and its text is left in its box.
  if (parsed.data.baseVersion !== undefined && bodyVersion(note.bodyMd) !== parsed.data.baseVersion && bodyMd !== note.bodyMd) {
    return NextResponse.json({ error: "conflict" }, { status: 409 });
  }
  // Always later than what it replaces, even within one millisecond.
  const savedAt = Math.max(Date.now(), note.updatedAt + 1);
  const before = mentionedContactIds(noteId);
  db.transaction(() => {
    db.update(notes)
      // The AI summary described the old text; once the note changes it
      // goes (and can be asked for again if the note is still long).
      .set({ bodyMd, updatedAt: savedAt, ...(bodyMd !== note.bodyMd ? { summaryAi: null } : {}) })
      .where(eq(notes.id, noteId))
      .run();
    // note_mentions rows are always derived from the body — resync fully.
    syncNoteMentions(noteId, bodyMd);
  });
  // A counting note counts for whoever it mentions (SPEC §3): a mention
  // added or removed by this save moves their cadence clock.
  if (note.countsForTouch) {
    const after = mentionedContactIds(noteId);
    const changed = [
      ...before.filter((id) => !after.includes(id)),
      ...after.filter((id) => !before.includes(id)),
    ];
    recomputeNoteContacts(changed);
  }
  return NextResponse.json({ savedAt });
}

import fs from "node:fs";
import path from "node:path";

import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";

import { DATA_DIR, db } from "@/db/client";
import { attachments, notes } from "@/db/schema";
import { isAuthenticated } from "@/lib/auth";
import { declaresOversizeBody, isCrossSiteRequest } from "@/lib/auth/request-guard";
import { isInlineImage } from "@/lib/notes/attachments";

const MAX_BYTES = 25 * 1024 * 1024; // 25 MB per file

// Upload an attachment for a note (multipart form: noteId + file).
export async function POST(req: NextRequest) {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // A page on another origin must not be able to post here with the
  // owner's cookie, and nothing is buffered that already says it is too big.
  if (isCrossSiteRequest(req.headers)) {
    return NextResponse.json({ error: "cross-site request refused" }, { status: 403 });
  }
  if (declaresOversizeBody(req.headers, MAX_BYTES + 64 * 1024)) {
    return NextResponse.json({ error: "file too large" }, { status: 413 });
  }
  const form = await req.formData().catch(() => null);
  const noteId = Number(form?.get("noteId"));
  const file = form?.get("file");
  if (!form || !Number.isInteger(noteId) || !(file instanceof File)) {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  if (file.size === 0 || file.size > MAX_BYTES) {
    return NextResponse.json({ error: "file too large" }, { status: 413 });
  }
  const note = db.select().from(notes).where(eq(notes.id, noteId)).get();
  if (!note) {
    return NextResponse.json({ error: "note not found" }, { status: 404 });
  }

  // Flatten any path components out of the client-supplied filename.
  // Letters and digits of any script are kept — "résumé 履歴書.pdf" should
  // come back under its own name — and everything else becomes "_".
  const safeName =
    path.basename(file.name).replaceAll(/[^\p{L}\p{N}._\- ]/gu, "_").slice(-120) ||
    "file";
  const relDir = path.join("attachments", String(noteId));
  fs.mkdirSync(path.join(DATA_DIR, relDir), { recursive: true });
  const relPath = path.join(relDir, `${Date.now()}-${safeName}`);
  fs.writeFileSync(
    path.join(DATA_DIR, relPath),
    Buffer.from(await file.arrayBuffer())
  );

  const row = db
    .insert(attachments)
    .values({
      noteId,
      filename: safeName,
      mime: file.type || "application/octet-stream",
      sizeBytes: file.size,
      path: relPath,
      createdAt: Date.now(),
    })
    .returning()
    .get();

  return NextResponse.json({
    id: row.id,
    filename: row.filename,
    mime: row.mime,
    // The creation time rides along: ids are reused after a delete, and
    // without it a new file could be shown from a browser's copy of an old one.
    url: `/api/attachments/${row.id}?v=${row.createdAt}`,
    isImage: isInlineImage(row.mime),
  });
}

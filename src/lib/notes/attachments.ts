// How an uploaded file is handed back (SPEC §2 attachments, §13
// hardening). The type a browser claims for an upload is the uploader's
// word: served back as-is, an .html or .svg file opens as a live page on
// Rolo's own origin, with the owner's session. Pure.

/** The only types shown in the page; everything else is a download. */
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function isInlineImage(mime: string): boolean {
  return INLINE_IMAGE_TYPES.has(mime.trim().toLowerCase());
}

/**
 * The headers an attachment is served with. An image of a known type is
 * shown; anything else — a PDF, a document, a file that calls itself an
 * image but is SVG — is sent as an opaque download. Either way the
 * browser is told not to guess the type, and that nothing in the
 * response may run script, load anything or be framed.
 */
export function attachmentHeaders(file: { mime: string; filename: string; etag: string }): Record<string, string> {
  const inline = isInlineImage(file.mime);
  // An ASCII stand-in for old clients, and the real name for the rest.
  const ascii = file.filename.replaceAll(/[^\x20-\x7e]/g, "_").replaceAll(/["\\]/g, "_") || "file";
  return {
    "Content-Type": inline ? file.mime.trim().toLowerCase() : "application/octet-stream",
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    // Checked with the server each time (a cheap 304): attachment ids are
    // reused after a delete, so a year-long cache could show the old file.
    "Cache-Control": "private, no-cache",
    ETag: file.etag,
  };
}

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { NextRequest, NextResponse } from "next/server";

import { DATA_DIR } from "@/db/client";
import { isAuthenticated } from "@/lib/auth";
import { parseCsv } from "@/lib/imports/csv";
import { decodeText } from "@/lib/imports/decode";
import {
  guessMapping,
  guessMappingFromRows,
  headerSignature,
  type Mapping,
} from "@/lib/imports/mapping";
import { parseVcards } from "@/lib/imports/vcard";
import { getSetting } from "@/lib/settings";
import { declaresOversizeBody, isCrossSiteRequest } from "@/lib/auth/request-guard";

const MAX_BYTES = 50 * 1024 * 1024;
const TOO_LARGE = "That file is larger than 50 MB, the most Rolo takes in one import. Split it in two and import each half.";
const TMP_DIR = path.join(DATA_DIR, "imports", "tmp");

// Uploads are only deleted on a successful apply; dry runs and abandoned
// previews would otherwise accumulate forever.
const MAX_UPLOAD_AGE_MS = 24 * 60 * 60 * 1000;

function cleanStaleUploads(): void {
  const cutoff = Date.now() - MAX_UPLOAD_AGE_MS;
  for (const name of fs.readdirSync(TMP_DIR)) {
    const p = path.join(TMP_DIR, name);
    try {
      if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { force: true });
    } catch {
      // Raced with another cleanup or the run step — nothing to do.
    }
  }
}

// Parse an uploaded file, stash it for the run step, return preview data.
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
    return NextResponse.json({ error: TOO_LARGE }, { status: 413 });
  }
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No file arrived. Choose the file again." }, { status: 400 });
  }
  if (file.size === 0) {
    return NextResponse.json({ error: "That file is empty — there is nothing in it to import." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: TOO_LARGE }, { status: 413 });
  }
  const buf = Buffer.from(await file.arrayBuffer());
  // A spreadsheet or a ZIP renamed to .csv reads as noise; say what it is.
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    return NextResponse.json(
      {
        error: /\.xlsx?$/i.test(file.name)
          ? "That is an Excel workbook. In Excel choose File → Save As → CSV, and upload the CSV."
          : "That is a ZIP or an Excel workbook, not a CSV or vCard file. A LinkedIn export ZIP goes in the LinkedIn card on the Imports page; a spreadsheet needs saving as CSV first.",
      },
      { status: 400 }
    );
  }
  const text = decodeText(buf).text;
  const sha = crypto.createHash("sha256").update(buf).digest("hex");

  const isVcf =
    /\.vcf$/i.test(file.name) || /^\s*BEGIN:VCARD/i.test(text.slice(0, 200));

  const token = crypto.randomBytes(16).toString("hex");
  fs.mkdirSync(TMP_DIR, { recursive: true });
  cleanStaleUploads();
  fs.writeFileSync(path.join(TMP_DIR, token), buf);
  fs.writeFileSync(
    path.join(TMP_DIR, `${token}.meta.json`),
    JSON.stringify({ fileName: path.basename(file.name), sha })
  );

  if (isVcf) {
    const cards = parseVcards(text);
    if (cards.length === 0) {
      return NextResponse.json(
        { error: "No contacts were found in that file. A vCard file has one BEGIN:VCARD … END:VCARD block per person." },
        { status: 400 }
      );
    }
    return NextResponse.json({
      token,
      kind: "vcard",
      totalRows: cards.length,
      sample: cards.slice(0, 5).map((c) => ({
        name:
          [c.firstName, c.lastName].filter(Boolean).join(" ") ||
          c.fullName ||
          c.emails[0]?.email ||
          "(unnamed)",
        company: c.company ?? "",
        emails: c.emails.length,
      })),
    });
  }

  const table = parseCsv(text);
  if (table.headers.length === 0) {
    return NextResponse.json({ error: "That file has no rows in it." }, { status: 400 });
  }
  if (table.rows.length === 0) {
    return NextResponse.json(
      { error: "That file has a header row and nothing under it — there is nobody to import." },
      { status: 400 }
    );
  }
  if (table.headers.length === 1) {
    return NextResponse.json(
      {
        error:
          "Rolo could only find one column in that file, so it cannot tell a name from an address. Open it in a spreadsheet, check each kind of information is in its own column, and save it again as CSV.",
      },
      { status: 400 }
    );
  }
  const signature = headerSignature(table.headers);
  // A template is remembered by the column titles; a file without titles has none to remember by.
  const savedMapping = table.headerless ? undefined : getSetting<Mapping>(`import.mapping.${signature}`);
  return NextResponse.json({
    token,
    kind: "csv",
    headers: table.headers,
    totalRows: table.rows.length,
    sampleRows: table.rows.slice(0, 5),
    suggestedMapping:
      savedMapping && savedMapping.length === table.headers.length
        ? savedMapping
        : table.headerless
          ? guessMappingFromRows(table.rows)
          : guessMapping(table.headers),
    usedSavedTemplate: Boolean(savedMapping && savedMapping.length === table.headers.length),
    headerless: table.headerless,
    signature,
  });
}

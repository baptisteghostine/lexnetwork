import fs from "node:fs";
import path from "node:path";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { DATA_DIR } from "@/db/client";
import { isAuthenticated } from "@/lib/auth";
import { parseCsv } from "@/lib/imports/csv";
import { decodeText } from "@/lib/imports/decode";
import {
  applyMapping,
  MAPPING_TARGETS,
  type Mapping,
} from "@/lib/imports/mapping";
import { parseVcards } from "@/lib/imports/vcard";
import { getSetting, setSetting } from "@/lib/settings";
import { executeImport } from "@/server/import-engine";
import { declaresOversizeBody, isCrossSiteRequest } from "@/lib/auth/request-guard";

const TMP_DIR = path.join(DATA_DIR, "imports", "tmp");

const runInput = z.object({
  token: z.string().regex(/^[0-9a-f]{32}$/),
  kind: z.enum(["csv", "vcard"]),
  mapping: z.array(z.enum(MAPPING_TARGETS)).optional(),
  signature: z.string().optional(),
  dryRun: z.boolean(),
  force: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // A page on another origin must not be able to post here with the
  // owner's cookie, and nothing is buffered that already says it is too big.
  if (isCrossSiteRequest(req.headers)) {
    return NextResponse.json({ error: "cross-site request refused" }, { status: 403 });
  }
  if (declaresOversizeBody(req.headers, 1024 * 1024)) {
    return NextResponse.json({ error: "request too large" }, { status: 413 });
  }
  const parsed = runInput.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  const { token, kind, mapping, signature, dryRun, force } = parsed.data;

  const filePath = path.join(TMP_DIR, token);
  const metaPath = path.join(TMP_DIR, `${token}.meta.json`);
  if (!fs.existsSync(filePath) || !fs.existsSync(metaPath)) {
    return NextResponse.json(
      { error: "That upload is no longer here (uploads are kept for a day). Choose the file again." },
      { status: 410 }
    );
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as {
    fileName: string;
    sha: string;
  };
  const text = decodeText(fs.readFileSync(filePath)).text;

  let rows;
  let headerless = false;
  if (kind === "vcard") {
    rows = parseVcards(text);
  } else {
    if (!mapping) {
      return NextResponse.json({ error: "mapping required" }, { status: 400 });
    }
    const table = parseCsv(text);
    headerless = table.headerless;
    // Slashed birthday dates follow the owner's region: a non-US phone
    // region reads 07/03 as 7 March (day-first), matching how the owner's
    // exports are actually written.
    const region = getSetting<string>("phone_default_region");
    // No region chosen: day-first, as nearly everywhere writes it, unless
    // the owner's clock is in the United States.
    const timezone = getSetting<string>("timezone") ?? "";
    const usClock = /^(America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Detroit|Boise|Indiana|Kentucky)|Pacific\/Honolulu|US\/)/.test(timezone);
    rows = applyMapping(table.headers, table.rows, mapping as Mapping, {
      dmyDates: region ? region !== "US" : !usClock,
    });
  }

  const result = executeImport({
    rows,
    kind: kind === "vcard" ? "vcard_import" : "csv_import",
    fileName: meta.fileName,
    fileSha256: meta.sha,
    mappingJson: mapping ? JSON.stringify(mapping) : undefined,
    dryRun,
    force,
  });

  if ("duplicateOf" in result) {
    return NextResponse.json({ duplicateOf: result.duplicateOf });
  }

  if (!dryRun) {
    // Remember the mapping for this header shape; clean up the upload.
    // (A file without column titles has no shape to remember it by.)
    if (mapping && signature && !headerless) {
      setSetting(`import.mapping.${signature}`, mapping);
    }
    fs.rmSync(filePath, { force: true });
    fs.rmSync(metaPath, { force: true });
    return NextResponse.json({ runId: result.runId, stats: result.stats });
  }
  return NextResponse.json({
    stats: result.stats,
    // Preview payload trimmed: the report page shows full detail post-run.
    plans: result.plans.slice(0, 200).map((p) => ({
      status: p.status,
      displayName: p.displayName,
      matchedBy: p.matchedBy,
      writes: p.writes,
      conflicts: p.conflicts,
      newEmails: p.newEmails.length,
      newPhones: p.newPhones.length,
      error: p.error,
    })),
  });
}

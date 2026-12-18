import { NextRequest, NextResponse } from "next/server";

import { driftWarning, type EnrichResult } from "@/lib/linkedin/enrich";
import {
  applyEnrichResults,
  applyProfilePayload,
  contactIdsFor,
  enrichEnabled,
  fullProfileRequests,
  recordUnreadableProfile,
  stampUnanswered,
  takeEnrichBatch,
} from "@/server/sync/linkedin-enrich";
import {
  EXTENSION_CORS as CORS,
  extensionOptions,
  extensionUnauthorized,
} from "@/server/sync/extension-http";

// Profile enrichment, extension side (SPEC §9d).
//
// Since 2026-12-18 an extension that says `v: 2` reads whole profiles:
// "next" also names the requests to try, "profile" takes one raw response
// back (parsed here, so a change in LinkedIn's shape is fixed by a deploy),
// "missing" stamps profiles that gave no answer, and "unreadable" keeps
// the shape of a response nothing could be read from. An older extension
// sends none of that and is served exactly as before.
//
// Two verbs on one route. "next" hands out a small batch of profiles worth
// looking up; "result" takes back what the extension found. Splitting them
// is what makes the trickle safe to interrupt: the extension can stop at
// any point — tab closed, LinkedIn refused, laptop shut — and the only
// cost is that a few profiles go unstamped and come round again.
//
// Auth is the same bearer token as the connection sync, for the same
// reason: this arrives cross-origin from a chrome-extension:// page, where
// Rolo's SameSite=Lax session cookie would never be sent.

const MAX_BATCH = 25;

export async function OPTIONS() {
  return extensionOptions();
}

export async function POST(req: NextRequest) {
  const denied = extensionUnauthorized(req);
  if (denied) return denied;

  if (!enrichEnabled()) {
    return NextResponse.json(
      {
        error:
          "Reading profiles is off. Turn on “Fill in profiles” in Settings → Integrations before running it.",
      },
      { status: 409, headers: CORS }
    );
  }

  const body = (await req.json().catch(() => null)) as {
    action?: unknown;
    v?: unknown;
    career?: unknown;
    batchSize?: unknown;
    results?: unknown;
    publicIdentifier?: unknown;
    payload?: unknown;
    identifiers?: unknown;
    detail?: unknown;
  } | null;
  // What the extension can do: 2 reads whole profiles.
  const v2 = body?.v === 2;
  const now = Date.now();

  if (body?.action === "next") {
    const requested =
      typeof body.batchSize === "number" && Number.isFinite(body.batchSize)
        ? Math.floor(body.batchSize)
        : 10;
    // `career: false` is a v2 extension saying no request it knows returns
    // a whole profile: it falls back to places only, as v1 always does.
    const career = v2 && body.career !== false;
    const batch = takeEnrichBatch(now, Math.max(1, Math.min(MAX_BATCH, requested)), { career });
    return NextResponse.json(career ? { ...batch, career: true, requests: fullProfileRequests() } : batch, { headers: CORS });
  }

  if (body?.action === "profile") {
    const identifier = typeof body.publicIdentifier === "string" ? body.publicIdentifier.trim().toLowerCase() : "";
    if (identifier === "" || identifier.length > 200 || typeof body.payload !== "object" || body.payload === null) {
      return NextResponse.json({ error: "publicIdentifier and payload required" }, { status: 400, headers: CORS });
    }
    return NextResponse.json(applyProfilePayload(identifier, body.payload, now), { headers: CORS });
  }

  if (body?.action === "missing") {
    const identifiers = Array.isArray(body.identifiers) ? body.identifiers.filter((i): i is string => typeof i === "string" && i.trim() !== "").slice(0, MAX_BATCH) : [];
    if (identifiers.length === 0) {
      return NextResponse.json({ error: "identifiers must be a non-empty array" }, { status: 400, headers: CORS });
    }
    return NextResponse.json({ stamped: stampUnanswered(identifiers, now) }, { headers: CORS });
  }

  if (body?.action === "unreadable") {
    if (typeof body.payload !== "object" || body.payload === null) {
      return NextResponse.json({ error: "payload required" }, { status: 400, headers: CORS });
    }
    recordUnreadableProfile(body.payload, typeof body.detail === "string" ? body.detail : "No request returned a profile with its career sections.", now);
    return NextResponse.json({ recorded: true }, { headers: CORS });
  }

  if (body?.action === "result") {
    if (!Array.isArray(body.results)) {
      return NextResponse.json(
        { error: "results must be an array" },
        { status: 400, headers: CORS }
      );
    }
    const results: EnrichResult[] = [];
    for (const raw of body.results) {
      if (typeof raw !== "object" || raw === null) continue;
      const r = raw as { publicIdentifier?: unknown; location?: unknown };
      if (typeof r.publicIdentifier !== "string") continue;
      const identifier = r.publicIdentifier.trim().toLowerCase();
      if (identifier === "") continue;
      results.push({
        publicIdentifier: identifier,
        location:
          typeof r.location === "string" && r.location.trim() !== ""
            ? r.location.trim()
            : null,
      });
    }
    if (results.length === 0) {
      return NextResponse.json(
        { error: "no usable results in the batch" },
        { status: 400, headers: CORS }
      );
    }

    const ids = contactIdsFor(results.map((r) => r.publicIdentifier));
    const applied = applyEnrichResults(results, ids, now);
    return NextResponse.json(
      {
        ...applied,
        // Surfaced rather than swallowed: an all-placeless round is much
        // more likely to be a shape change than a run of private profiles.
        warning: driftWarning(applied.summary),
      },
      { headers: CORS }
    );
  }

  return NextResponse.json(
    { error: "action must be 'next', 'profile', 'missing', 'unreadable' or 'result'" },
    { status: 400, headers: CORS }
  );
}

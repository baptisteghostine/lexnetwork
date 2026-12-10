import { NextResponse } from "next/server";

import { rawDb } from "@/db/client";
import { bootState } from "@/lib/boot-state";

export const dynamic = "force-dynamic";

/**
 * "Is this copy able to serve its user?" — for whoever runs it (the
 * upgrade script waits on this before moving to the next copy; SPEC §19).
 * No sign-in, and nothing about the user or their data in the answer: two
 * booleans' worth. A failed migration used to be a line in the log while
 * the server looked alive.
 */
export function GET(): NextResponse {
  const boot = bootState();
  let database = false;
  try {
    rawDb.prepare("SELECT 1").get();
    database = true;
  } catch {
    database = false;
  }
  const ok = database && boot?.failed !== true;
  return NextResponse.json(
    { ok, migrations: boot ? (boot.failed ? "failed" : "applied") : "unknown", database },
    { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } }
  );
}

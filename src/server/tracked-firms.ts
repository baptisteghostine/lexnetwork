import "server-only";

import { rawDb } from "@/db/client";
import { allFirms, firmKey, isSameHouse } from "@/server/firms-core";
import { listCampaignRecords } from "@/server/outreach-core";

// The firms the owner follows (owner request 2026-12-18): every firm with
// a tier, and every firm someone in a live campaign works at. Nothing is
// stored — it is read from the tiers and the campaigns each time — and
// it decides order and emphasis only: whose profile is read first, which
// job changes are shown first. It never decides what is written.

export type TrackedFirms = {
  /** Firm keys (firms-core `firmKey`), tiered or in a live campaign. */
  keys: Set<string>;
  /** A spelling for each, for reading a headline. */
  names: string[];
  /** Whether this employer is one of them, or part of one ("Goldman Sachs International"). */
  has(company: string | null | undefined): boolean;
};

export function trackedFirms(): TrackedFirms {
  const names = new Map<string, string>();
  for (const f of allFirms()) if (f.tier) names.set(f.companyKey, f.name);
  const groupIds = listCampaignRecords()
    .filter((c) => c.archivedAt === null)
    .map((c) => c.groupId);
  if (groupIds.length > 0) {
    const rows = rawDb
      .prepare(
        `SELECT DISTINCT c.company AS company FROM group_members m
           JOIN contacts c ON c.id = m.contact_id
          WHERE c.archived_at IS NULL AND c.company IS NOT NULL AND m.group_id IN (${groupIds.map(() => "?").join(",")})`
      )
      .all(...groupIds) as { company: string }[];
    for (const r of rows) {
      const key = firmKey(r.company);
      if (key && !names.has(key)) names.set(key, r.company.replace(/\s+/g, " ").trim());
    }
  }
  const keys = new Set(names.keys());
  const list = [...keys];
  return {
    keys,
    names: [...names.values()],
    has(company) {
      const key = firmKey(company);
      if (!key) return false;
      return keys.has(key) || list.some((k) => isSameHouse(k, key));
    },
  };
}

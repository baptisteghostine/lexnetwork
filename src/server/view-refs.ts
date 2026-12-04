import "server-only";

import { eq } from "drizzle-orm";

import { db } from "@/db/client";
import { views } from "@/db/schema";

/**
 * A saved view names its tags and groups by id, and ids are handed out
 * again: delete the tag "investor", create "family" next, and the view
 * "Investors to call" silently became a list of relatives. When a tag or
 * group is deleted, every view that named it now names a marker instead
 * (the id, negated — never a real id), so the view keeps saying "this
 * used a tag that no longer exists" instead of adopting the next one.
 *
 * Call inside the transaction that deletes the tag or group.
 */
export function retireFromViews(dim: "tag" | "group", id: number): void {
  for (const view of db.select({ id: views.id, filterJson: views.filterJson }).from(views).all()) {
    let filter: { clauses?: unknown };
    try {
      filter = JSON.parse(view.filterJson) as { clauses?: unknown };
    } catch {
      continue; // unreadable JSON names nothing
    }
    if (!Array.isArray(filter.clauses)) continue;
    let changed = false;
    for (const clause of filter.clauses as { dim?: unknown; ids?: unknown }[]) {
      if (clause?.dim !== dim || !Array.isArray(clause.ids) || !clause.ids.includes(id)) continue;
      clause.ids = clause.ids.map((x: unknown) => (x === id ? -id : x));
      changed = true;
    }
    if (changed) {
      db.update(views).set({ filterJson: JSON.stringify(filter), updatedAt: Date.now() }).where(eq(views.id, view.id)).run();
    }
  }
}

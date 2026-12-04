import type { Database } from "better-sqlite3";

import { normalizeForSearch } from "../search/rank";

/**
 * SQL functions the filter compiler relies on. Registered on the app's
 * connection (db/client.ts) and by any test that runs compiled SQL.
 *
 * `rolo_fold(text)`: lower-case and accent-free, the way search already
 * compares. SQLite's own LOWER() knows only A–Z, so "contains école"
 * missed "École Polytechnique" and "contains zurich" missed "Zürich".
 */
export function registerSqlFunctions(db: Database): void {
  db.function("rolo_fold", { deterministic: true }, (value: unknown) =>
    typeof value === "string" ? normalizeForSearch(value) : value
  );
}

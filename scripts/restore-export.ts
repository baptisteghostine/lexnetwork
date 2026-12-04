// Usage: npm run restore-export -- <path to rolo-export-….zip>
//
// Puts a full export (Settings → Data → Export everything) back into an
// EMPTY Rolo: every table, and the attachments folder. Stop the app
// first; point ROLO_DATA_DIR at a fresh data folder (or an empty
// `data/`). What an export deliberately leaves out — the password, the
// extension and connector tokens, the Google client secret, the mail
// password — is set again afterwards: open the app, choose a password,
// reconnect Google.
import fs from "node:fs";
import path from "node:path";

import { unzipSync, strFromU8 } from "fflate";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { DATA_DIR, db, rawDb } from "../src/db/client";
import { INSTANCE_TABLES, planRestore, restoreTableJson } from "../src/lib/export/build";

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error("Usage: npm run restore-export -- <path to rolo-export-….zip>");
  process.exit(1);
}

migrate(db, { migrationsFolder: "./src/db/migrations" });

const entries = unzipSync(new Uint8Array(fs.readFileSync(file)));
const tables = Object.keys(entries)
  .filter((name) => /^tables\/[A-Za-z0-9_]+\.json$/.test(name))
  .map((name) => ({ table: name.slice("tables/".length, -".json".length), json: strFromU8(entries[name]) }));
if (tables.length === 0) {
  console.error("That file is not a Rolo export: it has no tables/ folder.");
  process.exit(1);
}

const plan = planRestore(rawDb, tables);
if (!plan.ok) {
  console.error(plan.reason);
  process.exit(1);
}

let rows = 0;
for (const { table, json } of tables) {
  rows += restoreTableJson(rawDb, table, json, { keepExisting: INSTANCE_TABLES.has(table) });
}

const attachmentsDir = path.resolve(DATA_DIR, "attachments");
let files = 0;
for (const [name, bytes] of Object.entries(entries)) {
  if (!name.startsWith("attachments/") || name.endsWith("/")) continue;
  const target = path.resolve(attachmentsDir, name.slice("attachments/".length));
  // A name that climbs out of the folder is not written.
  if (!target.startsWith(attachmentsDir + path.sep)) continue;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
  files += 1;
}

console.log(`Restored ${rows} rows in ${tables.length} tables and ${files} attached files into ${DATA_DIR}.`);
console.log("Start Rolo, choose a password on the first screen, and reconnect Google in Settings.");

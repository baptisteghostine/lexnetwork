import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { LinkedInConnection } from "@/lib/imports/linkedin";
import type { ImportRow } from "@/lib/imports/types";

// Pre-launch audit (PLAN.md, I1 and I2): imports that turned one person
// into another. Run through the real import cores against a migrated
// database, the way an upload does.

let dataDir: string;
let rawDb: import("better-sqlite3").Database;
let importRows: (rows: ImportRow[], file: string) => void;
let importConnections: (rows: LinkedInConnection[], file: string) => void;

const people = () =>
  rawDb
    .prepare(
      `SELECT c.display_name AS name, c.title, c.company,
         (SELECT group_concat(email, ' ') FROM (SELECT email FROM contact_emails e WHERE e.contact_id = c.id ORDER BY e.id)) AS emails,
         (SELECT group_concat(phone_e164, ' ') FROM contact_phones p WHERE p.contact_id = c.id) AS phones,
         (SELECT count(*) FROM contact_socials s WHERE s.contact_id = c.id AND s.platform = 'linkedin') AS profiles
       FROM contacts c ORDER BY c.id`
    )
    .all() as { name: string; title: string | null; company: string | null; emails: string | null; phones: string | null; profiles: number }[];

const row = (over: Partial<ImportRow>): ImportRow => ({ emails: [], phones: [], socials: [], ...over });
const connection = (over: Partial<LinkedInConnection>): LinkedInConnection =>
  ({ firstName: "", lastName: "", profileUrl: null, profileUrlRaw: null, email: null, company: null, position: null, connectedOn: null, location: null, ...over }) as LinkedInConnection;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rolo-audit-imports-"));
  process.env.ROLO_DATA_DIR = dataDir;
  const client = await import("@/db/client");
  rawDb = client.rawDb;
  migrate(client.db, { migrationsFolder: path.join(__dirname, "../../src/db/migrations") });
  const engine = await import("@/server/import-engine");
  const linkedin = await import("@/server/linkedin-import");
  importRows = (rows, file) => {
    engine.executeImport({ rows, kind: "csv_import", fileName: file, fileSha256: file, dryRun: false, force: true });
  };
  importConnections = (rows, file) => {
    linkedin.executeLinkedInRows({ connections: rows, messages: [], ownerName: null, runKind: "linkedin_import", fileName: file });
  };
});

beforeEach(() => {
  for (const t of ["contacts", "sync_runs", "settings"]) rawDb.prepare(`DELETE FROM ${t}`).run();
  rawDb.prepare("INSERT INTO settings (key, value) VALUES ('phone_default_region', '\"GB\"')").run();
});

afterAll(() => {
  rawDb?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("I1 — two rows that share a number or a mailbox", () => {
  const file = [
    row({ firstName: "Alice", lastName: "Martin", title: "Partner", emails: [{ email: "alice@firm.example" }], phones: [{ phone: "020 7946 0000" }] }),
    // Same switchboard. Before: matched Alice by phone and renamed her Bob Keller.
    row({ firstName: "Bob", lastName: "Keller", title: "Associate", phones: [{ phone: "+44 20 7946 0000" }] }),
    // A shared mailbox.
    row({ firstName: "Carla", lastName: "Reyes", emails: [{ email: "office@firm.example" }] }),
    row({ firstName: "Dmitri", lastName: "Orlov", emails: [{ email: "office@firm.example" }] }),
  ];

  it("stay separate people, and importing the file again changes nothing", () => {
    importRows(file, "firm.csv");
    const first = people();
    expect(first.map((p) => [p.name, p.title])).toEqual([
      ["Alice Martin", "Partner"],
      ["Bob Keller", "Associate"],
      ["Carla Reyes", null],
      ["Dmitri Orlov", null],
    ]);
    expect(first[0].phones).toBe("+442079460000");
    expect(first[1].phones).toBe("+442079460000");
    importRows(file, "firm-again.csv");
    expect(people()).toEqual(first);
  });

  it("the same person under a short name or with one more detail is still matched", () => {
    importRows(file, "firm.csv");
    importRows(
      [
        row({ firstName: "Ali", lastName: "Martin", company: "Firm LLP", emails: [{ email: "alice@firm.example" }] }),
        row({ firstName: "Bob", lastName: "Keller", emails: [{ email: "bob@firm.example" }], phones: [{ phone: "020 7946 0000" }] }),
        // Someone with no name of their own in the file belongs to whoever has the address.
        row({ company: "Reyes Ltd", emails: [{ email: "office@firm.example" }] }),
      ],
      "update.csv"
    );
    const now = people();
    expect(now).toHaveLength(4);
    expect(now[0]).toMatchObject({ company: "Firm LLP", emails: "alice@firm.example" });
    expect(now[1]).toMatchObject({ name: "Bob Keller", emails: "bob@firm.example" });
    expect(now[2]).toMatchObject({ name: "Carla Reyes", company: "Reyes Ltd" });
  });
});

describe("I2 — a new LinkedIn connection who shares a name with someone already there", () => {
  const first = connection({ firstName: "John", lastName: "Smith", profileUrl: "linkedin.com/in/john-smith-1", profileUrlRaw: "https://www.linkedin.com/in/john-smith-1", company: "Acme", position: "Engineer" });
  const second = connection({ firstName: "John", lastName: "Smith", profileUrl: "linkedin.com/in/john-smith-2", profileUrlRaw: "https://www.linkedin.com/in/john-smith-2", company: "Globex", position: "Designer" });

  it("is a new person — not folded into the namesake — and later imports do not rewrite either", () => {
    importConnections([first], "january.zip");
    importConnections([first, second], "february.zip");
    // Before: one John Smith with two profiles, whose job flipped between
    // Acme and Globex on every import.
    const after = people();
    expect(after.map((p) => [p.name, p.company, p.title, p.profiles])).toEqual([
      ["John Smith", "Acme", "Engineer", 1],
      ["John Smith", "Globex", "Designer", 1],
    ]);
    importConnections([first, second], "march.zip");
    importConnections([second, first], "april.zip");
    expect(people()).toEqual(after);
    expect((rawDb.prepare("SELECT count(*) AS n FROM contact_changes").get() as { n: number }).n).toBe(0);
  });

  it("a namesake with no LinkedIn profile of their own is still recognised by name", () => {
    importRows([row({ firstName: "John", lastName: "Smith" })], "address-book.csv");
    importConnections([first], "january.zip");
    expect(people().map((p) => [p.name, p.company, p.profiles])).toEqual([["John Smith", "Acme", 1]]);
  });
});

describe("I18 — a photo from a vCard", () => {
  const jpeg = { mime: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64") };
  const photoOf = (name: string) =>
    (rawDb.prepare("SELECT id, photo_path FROM contacts WHERE display_name = ?").get(name) as { id: number; photo_path: string | null });

  it("is not stored under the contact's id alone, which the next contact would inherit", () => {
    importRows([row({ firstName: "Ana", lastName: "Silva", photoBase64: jpeg })], "one.vcf");
    const ana = photoOf("Ana Silva");
    expect(ana.photo_path).toMatch(new RegExp(`^attachments/photos/${ana.id}-[0-9a-f]{12}\\.jpg$`));
    expect(fs.existsSync(path.join(dataDir, ana.photo_path!))).toBe(true);

    rawDb.prepare("DELETE FROM contacts WHERE id = ?").run(ana.id);
    importRows([row({ firstName: "Zed", lastName: "Newcomer", photoBase64: jpeg })], "two.vcf");
    const zed = photoOf("Zed Newcomer");
    expect(zed.id).toBe(ana.id); // the id was handed out again
    expect(zed.photo_path).not.toBe(ana.photo_path);
  });

  it("is kept only when it is a picture a browser shows as one", () => {
    importRows([row({ firstName: "Eve", lastName: "Script", photoBase64: { mime: "image/svg+xml", data: Buffer.from("<svg onload='x()'/>").toString("base64") } })], "svg.vcf");
    expect(photoOf("Eve Script").photo_path).toBeNull();
  });
});

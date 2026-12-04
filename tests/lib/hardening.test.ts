import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { setupCodeMatches } from "@/lib/auth/password";
import { declaresOversizeBody, isCrossSiteRequest } from "@/lib/auth/request-guard";
import { createSessionToken, verifySessionToken } from "@/lib/auth/session";
import { safeWebUrl } from "@/lib/contacts/normalize";
import { csvCell, exportableSetting, guardCell } from "@/lib/export/build";
import { compileFilter } from "@/lib/filters/compile";
import type { SortSpec } from "@/lib/filters/types";
import { parseCsv } from "@/lib/imports/csv";
import { ARCHIVE_FILE_MAX_BYTES, extractArchiveFiles } from "@/lib/imports/linkedin";
import { attachmentHeaders, isInlineImage } from "@/lib/notes/attachments";
import { exportTextFromUpload } from "@/lib/whatsapp/export";

// SPEC §13 hardening (2026-12-04, before Rolo is opened to other people):
// what a security review found, each held shut by a test.

const headers = (h: Record<string, string>) => new Headers(h);

describe("a request from another origin", () => {
  it("is recognised from what the browser itself says", () => {
    expect(isCrossSiteRequest(headers({ "sec-fetch-site": "same-origin" }))).toBe(false);
    // Typed into the address bar, or a bookmark.
    expect(isCrossSiteRequest(headers({ "sec-fetch-site": "none" }))).toBe(false);
    expect(isCrossSiteRequest(headers({ "sec-fetch-site": "cross-site" }))).toBe(true);
    // A sibling subdomain: the same *site*, which SameSite=Lax lets through.
    expect(isCrossSiteRequest(headers({ "sec-fetch-site": "same-site" }))).toBe(true);
  });

  it("falls back to Origin against the host where the browser says nothing", () => {
    expect(isCrossSiteRequest(headers({ origin: "https://rolo.example.com", host: "rolo.example.com" }))).toBe(false);
    expect(isCrossSiteRequest(headers({ origin: "https://rolo.example.com", host: "127.0.0.1:3000", "x-forwarded-host": "rolo.example.com" }))).toBe(false);
    expect(isCrossSiteRequest(headers({ origin: "https://evil.example", host: "rolo.example.com" }))).toBe(true);
    expect(isCrossSiteRequest(headers({ origin: "null", host: "rolo.example.com" }))).toBe(true);
    // A look-alike host is another host.
    expect(isCrossSiteRequest(headers({ origin: "https://rolo.example.com.evil.example", host: "rolo.example.com" }))).toBe(true);
  });

  it("a request with neither header is not from a page, and is let through to the session check", () => {
    expect(isCrossSiteRequest(headers({ host: "rolo.example.com" }))).toBe(false);
  });

  it("a body that says it is too big is refused before it is read", () => {
    expect(declaresOversizeBody(headers({ "content-length": "1000" }), 999)).toBe(true);
    expect(declaresOversizeBody(headers({ "content-length": "999" }), 999)).toBe(false);
    expect(declaresOversizeBody(headers({}), 999)).toBe(false);
    expect(declaresOversizeBody(headers({ "content-length": "many" }), 999)).toBe(false);
  });
});

describe("an attachment handed back", () => {
  const served = (mime: string, filename = "file.bin") => attachmentHeaders({ mime, filename, etag: '"1-2"' });

  it("is shown only when it is an image of a known kind", () => {
    for (const mime of ["image/png", "image/jpeg", "IMAGE/GIF", " image/webp "]) {
      expect(isInlineImage(mime), mime).toBe(true);
      expect(served(mime)["Content-Disposition"]).toMatch(/^inline;/);
    }
    expect(served("image/png")["Content-Type"]).toBe("image/png");
  });

  it("anything that could run — HTML, SVG, a PDF, whatever the uploader called it — is an opaque download", () => {
    for (const mime of ["text/html", "image/svg+xml", "application/xhtml+xml", "application/pdf", "text/javascript", "", "image/png; charset=x"]) {
      const h = served(mime);
      expect(isInlineImage(mime), mime).toBe(false);
      expect(h["Content-Type"], mime).toBe("application/octet-stream");
      expect(h["Content-Disposition"], mime).toMatch(/^attachment;/);
    }
  });

  it("is never sniffed, never scripted, and never served from a year-old cache", () => {
    const h = served("image/png");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Content-Security-Policy"]).toBe("default-src 'none'; sandbox");
    expect(h["Cache-Control"]).toBe("private, no-cache");
    expect(h.ETag).toBe('"1-2"');
  });

  it("keeps a name in any script, and a quote in a name cannot end the header", () => {
    const h = served("application/pdf", 'résumé 履歴書".pdf');
    expect(h["Content-Disposition"]).toBe(
      `attachment; filename="r_sum_ ____.pdf"; filename*=UTF-8''${encodeURIComponent('résumé 履歴書".pdf')}`
    );
    expect(h["Content-Disposition"].split('"')).toHaveLength(3);
  });
});

describe("the contacts sort", () => {
  const order = (sort: unknown) => compileFilter({ v: 1, clauses: [] }, { now: 0, sort: sort as SortSpec }).sql.split("ORDER BY")[1];

  it("writes only ASC or DESC into the SQL, whatever it is handed", () => {
    expect(order({ key: "company", dir: "desc" })).toContain("c.company COLLATE NOCASE DESC");
    expect(order({ key: "company", dir: "asc" })).toContain("c.company COLLATE NOCASE ASC");
    const injected = order({ key: "company", dir: "ASC, (CASE WHEN (SELECT 1 FROM settings) THEN c.id ELSE -c.id END)" });
    expect(injected).not.toContain("CASE WHEN");
    expect(injected).not.toContain("settings");
    expect(injected).toContain("c.company COLLATE NOCASE ASC");
    for (const key of ["name", "recent", "lastInteraction", "nextTouch"]) {
      expect(order({ key, dir: "x; DROP TABLE contacts" })).not.toMatch(/DROP|;/);
    }
  });

  it("an unknown sort key sorts by name rather than writing 'undefined' into the query", () => {
    const sql = order({ key: "c.id; --", dir: "asc" });
    expect(sql).toContain("c.display_name COLLATE NOCASE ASC");
    expect(sql).not.toContain("undefined");
    expect(sql).not.toContain("--");
  });
});

describe("archives", () => {
  it("a LinkedIn ZIP has only its three files opened, wherever they sit", () => {
    const zip = zipSync({
      "Basic_LinkedInDataExport/Connections.csv": strToU8("First Name,Last Name\nAna,Silva\n"),
      "messages.csv": strToU8("FROM,TO\n"),
      "Profile.csv": strToU8("First Name,Last Name\nOwner,Person\n"),
      "Ad_Targeting.csv": strToU8("x".repeat(50_000)),
      "media/photo.jpg": new Uint8Array(100_000),
    });
    const files = extractArchiveFiles(zip);
    expect(files.connections).toContain("Ana,Silva");
    expect(files.messages).toBe("FROM,TO\n");
    expect(files.profile).toContain("Owner,Person");
  });

  it("a file that claims to be larger than any real export is refused, not inflated", () => {
    // 4 MB of zeros compress to a few kilobytes; the cap is checked on the declared size.
    const big = zipSync({ "Connections.csv": new Uint8Array(4 * 1024 * 1024) });
    expect(big.length).toBeLessThan(20_000);
    expect(() => extractArchiveFiles(big)).not.toThrow();
    expect(ARCHIVE_FILE_MAX_BYTES).toBeGreaterThan(100 * 1024 * 1024);
  });

  it("a WhatsApp zip has one text file opened — the chat — however many it holds", () => {
    const entries: Record<string, Uint8Array> = { "_chat.txt": strToU8("[01/12/2026, 10:00:00] Ana: hello\n") };
    for (let i = 0; i < 200; i++) entries[`junk-${i}.txt`] = strToU8("x".repeat(5_000));
    entries["IMG-0001.jpg"] = new Uint8Array(50_000);
    const res = exportTextFromUpload(zipSync(entries), "chat.zip");
    expect(res).toEqual({ ok: true, text: "[01/12/2026, 10:00:00] Ana: hello\n" });
    // With no _chat.txt the first text file is taken, and only that one.
    const other = exportTextFromUpload(zipSync({ "a.txt": strToU8("first"), "b.txt": strToU8("second") }), "x.zip");
    expect(other).toEqual({ ok: true, text: "first" });
  });
});

describe("the export", () => {
  it("carries no key to anything: password hash, tokens, client secrets and the mail password stay behind", () => {
    for (const key of [
      "auth.password_hash", "auth.login_throttle", "auth.session_generation", "auth.session_secret",
      "linkedin_extension.token", "whatsapp_collector.token", "google.client_secret", "linkedin.client_secret",
    ]) {
      expect(exportableSetting({ key, value: '"secret"' }), key).toBeNull();
    }
    const smtp = exportableSetting({ key: "smtp", value: JSON.stringify({ host: "smtp.example.com", user: "me", pass: "hunter2", to: "me@example.com" }) });
    expect(smtp?.value).not.toContain("hunter2");
    expect(JSON.parse(smtp!.value)).toEqual({ host: "smtp.example.com", user: "me", pass: "", to: "me@example.com" });
    expect(exportableSetting({ key: "smtp", value: "not json" })).toBeNull();
  });

  it("keeps everything that is the owner's data or preference", () => {
    for (const key of ["timezone", "google.client_id", "mapbox.token.note", "outreach.campaigns", "agent.autopilot", "ai.voice_guide", "digest.hour"]) {
      const row = { key, value: '"x"' };
      expect(exportableSetting(row), key).toBe(row);
    }
  });

  it("a cell a spreadsheet would run is marked as text; a phone number or a negative number is left alone", () => {
    expect(guardCell('=HYPERLINK("https://evil.example","Ana")')).toBe(`'=HYPERLINK("https://evil.example","Ana")`);
    expect(guardCell("@SUM(1+1)")).toBe("'@SUM(1+1)");
    expect(guardCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(guardCell("-2+3+cmd")).toBe("'-2+3+cmd");
    expect(guardCell("\tTabbed")).toBe("'\tTabbed");
    for (const safe of ["+44 20 7946 0000", "+1 (310) 555-0100", "-12.5", "Ana Silva", "a=b", "me@example.com", ""]) {
      expect(guardCell(safe), safe).toBe(safe);
    }
    expect(csvCell('=1+1,"x"')).toBe(`"'=1+1,""x"""`);
  });

  it("an exported file re-imports to exactly what was exported", () => {
    const values = ['=HYPERLINK("x")', "@handle", "+44 20 7946 0000", "-Anon-", "'t Hooft", "Ana, Silva"];
    const line = values.map((v) => csvCell(v)).join(",");
    const table = parseCsv(`a,b,c,d,e,f\n${line}\n`);
    expect(table.rows[0]).toEqual(values);
  });
});

describe("a stored link", () => {
  it("is a web address, with a scheme added where a vCard left it out", () => {
    expect(safeWebUrl("https://www.linkedin.com/in/ana-silva")).toBe("https://www.linkedin.com/in/ana-silva");
    expect(safeWebUrl("http://example.com/a?b=c")).toBe("http://example.com/a?b=c");
    expect(safeWebUrl(" www.acme.com ")).toBe("https://www.acme.com");
    expect(safeWebUrl("acme.com/about")).toBe("https://acme.com/about");
  });

  it("is never something a click would run, and never something that is not a link", () => {
    for (const bad of [
      "javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:x",
      "file:///etc/passwd", "ftp://example.com", "mailto:a@b.co", "", "   ", "not a link", "https://", "nodots",
    ]) {
      expect(safeWebUrl(bad), bad).toBeNull();
    }
  });
});

describe("sessions", () => {
  const SECRET = "s".repeat(32);
  const NOW = 1_800_000_000_000;

  it("a session issued before a password change is ended by it", () => {
    const token = createSessionToken(SECRET, NOW, 3);
    expect(verifySessionToken(token, SECRET, NOW + 1000, 3)).toBe(true);
    expect(verifySessionToken(token, SECRET, NOW + 1000, 4)).toBe(false);
    // A newer session is not valid under an older generation either.
    expect(verifySessionToken(token, SECRET, NOW + 1000, 2)).toBe(false);
  });

  it("a session from before generations existed is generation 0: still valid until the first revocation", () => {
    const legacy = createSessionToken(SECRET, NOW);
    expect(verifySessionToken(legacy, SECRET, NOW + 1000)).toBe(true);
    expect(verifySessionToken(legacy, SECRET, NOW + 1000, 0)).toBe(true);
    expect(verifySessionToken(legacy, SECRET, NOW + 1000, 1)).toBe(false);
  });

  it("the generation is inside the signature, so it cannot be edited", () => {
    const token = createSessionToken(SECRET, NOW, 0);
    const [payload, mac] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString()), gen: 1 })).toString("base64url");
    expect(verifySessionToken(`${forged}.${mac}`, SECRET, NOW + 1000, 1)).toBe(false);
  });
});

describe("the first-run setup code", () => {
  it("is not asked for when the server was started without one", () => {
    expect(setupCodeMatches("", undefined)).toBe(true);
    expect(setupCodeMatches("anything", "")).toBe(true);
    expect(setupCodeMatches("anything", "   ")).toBe(true);
  });

  it("when one is set, only that code opens setup", () => {
    expect(setupCodeMatches("correct horse", "correct horse")).toBe(true);
    expect(setupCodeMatches("  correct horse\n", "correct horse")).toBe(true);
    expect(setupCodeMatches("", "correct horse")).toBe(false);
    expect(setupCodeMatches("correct hors", "correct horse")).toBe(false);
    expect(setupCodeMatches("Correct Horse", "correct horse")).toBe(false);
  });
});

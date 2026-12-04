// RFC 4180 CSV parser. Hand-rolled rather than a dependency: the grammar is
// ~50 lines, and we need exact control over BOM, CRLF, quoted fields,
// escaped quotes, and duplicate headers (tests in tests/lib/imports).

export type CsvTable = {
  headers: string[];
  rows: string[][];
  /** The separator the file was read with. */
  delimiter: string;
  /** The file had no header row: `headers` are "Column 1", "Column 2", … and the first line is a person. */
  headerless: boolean;
};

const DELIMITERS = [",", ";", "\t", "|"] as const;

/**
 * Which character separates the cells. A comma is only the default:
 * Excel in most of Europe writes semicolons, "Text (tab delimited)" and
 * copy-paste write tabs. Counted outside quotes over the first lines; the
 * one that splits every line into the same number of cells (more than
 * one) wins, and a comma wins a tie.
 */
export function detectDelimiter(text: string): string {
  const lines: string[] = [];
  let line = "";
  let inQuotes = false;
  for (let i = 0; i < text.length && lines.length < 10; i++) {
    const ch = text[i];
    if (ch === '"') inQuotes = !inQuotes;
    if (!inQuotes && (ch === "\n" || ch === "\r")) {
      if (line.trim() !== "") lines.push(line);
      line = "";
      continue;
    }
    line += ch;
  }
  if (line.trim() !== "" && lines.length < 10) lines.push(line);
  if (lines.length === 0) return ",";

  let best = ",";
  let bestScore = 0;
  for (const d of DELIMITERS) {
    const counts = lines.map((l) => {
      let n = 0;
      let quoted = false;
      for (const ch of l) {
        if (ch === '"') quoted = !quoted;
        else if (ch === d && !quoted) n++;
      }
      return n;
    });
    if (counts[0] === 0) continue;
    const consistent = counts.filter((c) => c === counts[0]).length;
    // Lines that agree with the header, weighted by how many cells it makes.
    const score = consistent * 1000 + counts[0];
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

/** A cell that can only be a person's data, never a column title. */
function looksLikeData(cell: string): boolean {
  const v = cell.trim();
  return (
    /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) ||
    /^https?:\/\//i.test(v) ||
    (/^\+?[\d\s().-]{7,}$/.test(v) && v.replace(/\D/g, "").length >= 7)
  );
}

export function parseCsv(input: string): CsvTable {
  // Strip UTF-8 BOM.
  let text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  // Excel's own hint, written as the first line of some exports.
  let delimiter: string;
  const hint = /^sep=(.)\r?\n/i.exec(text);
  if (hint) {
    delimiter = hint[1];
    text = text.slice(hint[0].length);
  } else {
    delimiter = detectDelimiter(text);
  }
  // Normalize line endings inside the state machine (CRLF handled inline).
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let inQuotes = false;
  let i = 0;

  const endField = () => {
    // A leading apostrophe before a formula character is a spreadsheet's
    // "this is text" mark — Rolo's own export writes it (export/build.ts
    // guardCell) and so do careful people. It is not part of the value.
    record.push(/^'[=@+\-\t\r]/.test(field) ? field.slice(1) : field);
    field = "";
  };
  const endRecord = () => {
    endField();
    records.push(record);
    record = [];
  };

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === "") {
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === delimiter) {
      endField();
      i++;
      continue;
    }
    if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      endRecord();
      i++;
      continue;
    }
    if (ch === "\n") {
      endRecord();
      i++;
      continue;
    }
    field += ch;
    i++;
  }
  // Trailing field/record (no final newline).
  if (field !== "" || record.length > 0) endRecord();

  // Drop fully-empty records (blank lines).
  const nonEmpty = records.filter((r) => r.some((c) => c.trim() !== ""));
  if (nonEmpty.length === 0) return { headers: [], rows: [], delimiter, headerless: false };

  // A first line holding an address, a number or a link is a person, not
  // column titles: the file has no header row. Without this the first
  // person became the headers and was lost.
  const headerless = nonEmpty[0].some(looksLikeData);
  const headers = headerless
    ? nonEmpty[0].map((_, i) => `Column ${i + 1}`)
    : dedupeHeaders(nonEmpty[0].map((h) => h.trim()));
  const rows = nonEmpty.slice(headerless ? 0 : 1).map((r) => {
    // Pad/truncate to header width so downstream indexing is safe.
    const out = r.slice(0, headers.length);
    while (out.length < headers.length) out.push("");
    return out;
  });
  return { headers, rows, delimiter, headerless };
}

/** "Email", "Email" → "Email", "Email (2)" so mapping stays addressable. */
function dedupeHeaders(headers: string[]): string[] {
  const seen = new Map<string, number>();
  return headers.map((h) => {
    const count = seen.get(h) ?? 0;
    seen.set(h, count + 1);
    return count === 0 ? h : `${h} (${count + 1})`;
  });
}

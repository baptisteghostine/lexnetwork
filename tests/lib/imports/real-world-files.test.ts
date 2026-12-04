import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { detectDelimiter, parseCsv } from "@/lib/imports/csv";
import { decodeText } from "@/lib/imports/decode";
import { inferOwnerFromMessages, parseMessages, parseProfileOwnerName } from "@/lib/imports/linkedin";
import {
  applyMapping,
  emailsInCell,
  guessMapping,
  guessMappingFromRows,
  parseBirthdayCell,
  saneBirthday,
} from "@/lib/imports/mapping";
import { couldBeSamePerson } from "@/lib/imports/planner";
import { parseVcards } from "@/lib/imports/vcard";

// Pre-launch audit (PLAN.md, I3 I7 I8 I15 I19): the files a stranger
// uploads are not the author's. Each case here was read wrong, silently.

const latin1 = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));
const utf16le = (s: string, bom = true) => {
  const body = Buffer.from(s, "utf16le");
  return bom ? Buffer.concat([Buffer.from([0xff, 0xfe]), body]) : body;
};

describe("I7 — the bytes of a file", () => {
  it("reads UTF-8 with or without a mark", () => {
    expect(decodeText(Buffer.from("Name\nJosé Müller\n", "utf8"))).toEqual({ text: "Name\nJosé Müller\n", encoding: "utf-8" });
    expect(decodeText(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("Zoë", "utf8")])).text).toBe("Zoë");
  });

  it("reads a Windows 'ANSI' file as Windows-1252 instead of turning names into �", () => {
    const decoded = decodeText(latin1("Name;Company\nJosé Müller;Crédit Agricole\nZoë Brontë;Nestlé\n"));
    expect(decoded.encoding).toBe("windows-1252");
    expect(decoded.text).toContain("José Müller;Crédit Agricole");
    expect(decoded.text).not.toContain("�");
    // Windows-1252's own characters, which are not Latin-1's.
    expect(decodeText(Uint8Array.from([0x93, 0x4f, 0x92, 0x4e, 0x65, 0x69, 0x6c, 0x94, 0x20, 0x80, 0xe9])).text).toBe("“O’Neil” €é");
  });

  it("reads Excel's 'Unicode text' (UTF-16), marked or not", () => {
    const text = "First Name\tEmail\nAna\tana@example.com\n";
    expect(decodeText(utf16le(text))).toEqual({ text, encoding: "utf-16le" });
    expect(decodeText(utf16le(text, false))).toEqual({ text, encoding: "utf-16le" });
    const be = Buffer.from(utf16le(text, false));
    be.swap16();
    expect(decodeText(Buffer.concat([Buffer.from([0xfe, 0xff]), be])).text).toBe(text);
  });
});

describe("I7 — what separates the cells", () => {
  it("a European Excel export uses semicolons", () => {
    const t = parseCsv("First Name;Last Name;E-mail Address;Company\nAna;Silva;ana@example.com;Acme, Inc.\nBen;Hart;ben@example.com;Hart & Co\n");
    expect(t.delimiter).toBe(";");
    expect(t.headers).toEqual(["First Name", "Last Name", "E-mail Address", "Company"]);
    expect(t.rows[0]).toEqual(["Ana", "Silva", "ana@example.com", "Acme, Inc."]);
  });

  it("tab-delimited text and pipes are read; a comma inside quotes does not fool it", () => {
    expect(parseCsv("Name\tEmail\nAna Silva\tana@example.com\n").rows).toEqual([["Ana Silva", "ana@example.com"]]);
    expect(parseCsv("Name|Email\nAna Silva|ana@example.com\n").rows).toEqual([["Ana Silva", "ana@example.com"]]);
    expect(detectDelimiter('Name,Notes\n"Silva, Ana","met; liked; follow up"\n')).toBe(",");
    expect(detectDelimiter('"Name";"Notes"\n"Silva, Ana";"a, b, c, d"\n')).toBe(";");
  });

  it("honours Excel's sep= line", () => {
    const t = parseCsv("sep=;\nName;Email\nAna;ana@example.com\n");
    expect(t.headers).toEqual(["Name", "Email"]);
    expect(t.rows).toEqual([["Ana", "ana@example.com"]]);
  });

  it("an ordinary comma file is read exactly as before", () => {
    const t = parseCsv("a,b,c\n1,2,3\n");
    expect(t).toEqual({ headers: ["a", "b", "c"], rows: [["1", "2", "3"]], delimiter: ",", headerless: false });
  });
});

describe("I7 — a file with no header row", () => {
  it("keeps the first person and guesses the columns from what is in them", () => {
    const t = parseCsv("Ana Silva,ana@example.com,+44 20 7946 0000,Acme\nBen Hart,ben@example.com,+44 20 7946 0001,Hart & Co\n");
    expect(t.headerless).toBe(true);
    expect(t.headers).toEqual(["Column 1", "Column 2", "Column 3", "Column 4"]);
    expect(t.rows).toHaveLength(2);
    const mapping = guessMappingFromRows(t.rows);
    expect(mapping).toEqual(["full_name", "email", "phone", "ignore"]);
    const [ana] = applyMapping(t.headers, t.rows, mapping);
    expect(ana).toMatchObject({ fullName: "Ana Silva", emails: [{ email: "ana@example.com" }], phones: [{ phone: "+44 20 7946 0000" }] });
  });

  it("column titles are never mistaken for a person", () => {
    expect(parseCsv("Name,E-mail Address,Phone 1 - Value\nAna,ana@example.com,123\n").headerless).toBe(false);
  });
});

describe("I15 — an Outlook export", () => {
  const headers =
    "Title,First Name,Middle Name,Last Name,Suffix,Company,Department,Job Title,Business Street,Business City,Business Country/Region,Home City,Business Fax,Business Phone,Business Phone 2,Home Phone,Mobile Phone,Other Phone,Primary Phone,Birthday,E-mail Address,E-mail Type,E-mail Display Name,E-mail 2 Address,Notes,Web Page".split(",");

  it("keeps the job title and every phone", () => {
    const mapping = guessMapping(headers);
    const of = (h: string) => mapping[headers.indexOf(h)];
    expect(of("Title")).toBe("ignore"); // "Mr" — not the job
    expect(of("Job Title")).toBe("title");
    expect(["Business Phone", "Business Phone 2", "Home Phone", "Mobile Phone", "Other Phone", "Primary Phone"].map(of)).toEqual(Array(6).fill("phone"));
    expect(of("Business Fax")).toBe("ignore");
    expect([of("E-mail Address"), of("E-mail 2 Address"), of("E-mail Type"), of("E-mail Display Name")]).toEqual(["email", "email", "ignore", "ignore"]);
    expect([of("Company"), of("Business City"), of("Home City"), of("Notes"), of("Web Page"), of("Birthday")]).toEqual([
      "company", "location", "ignore", "bio", "website", "birthday",
    ]);

    const cells = "Mr,Marc,,Dubois,,Acme,Sales,Head of Sales,1 Rue X,Paris,France,Lyon,+33 1 00 00 00 99,+33 1 00 00 00 01,,+33 4 00 00 00 02,+33 6 00 00 00 03,,,5/14/1980,marc@acme.example,SMTP,Marc Dubois,marc@home.example,Met in Lyon,www.acme.example".split(",");
    const [row] = applyMapping(headers, [cells], mapping);
    expect(row).toMatchObject({ firstName: "Marc", lastName: "Dubois", title: "Head of Sales", company: "Acme", location: "Paris" });
    expect(row.phones.map((p) => p.phone)).toEqual(["+33 1 00 00 00 01", "+33 4 00 00 00 02", "+33 6 00 00 00 03"]);
    expect(row.emails.map((e) => e.email)).toEqual(["marc@acme.example", "marc@home.example"]);
    expect(row.birthday).toEqual({ year: 1980, month: 5, day: 14 });
  });

  it("without a Job Title column, Title is still the job", () => {
    expect(guessMapping(["Name", "Title", "Company"])).toEqual(["full_name", "title", "company"]);
  });

  it("recognises the column names other address books use", () => {
    expect(guessMapping(["Work Email", "Personal Email", "Mobile Number", "Telephone", "Organisation", "Role", "Date of Birth", "Country"])).toEqual([
      "email", "email", "phone", "phone", "company", "title", "birthday", "location",
    ]);
  });
});

describe("I19 — values that were dropped or stored wrong", () => {
  it("reads birthdays the way people write them", () => {
    const cases: [string, boolean, unknown][] = [
      ["1980-05-14", false, { year: 1980, month: 5, day: 14 }],
      ["1980-05-14T00:00:00Z", false, { year: 1980, month: 5, day: 14 }],
      ["1980/05/14", false, { year: 1980, month: 5, day: 14 }],
      ["14.05.1980", false, { year: 1980, month: 5, day: 14 }],
      ["14/05/1980", false, { year: 1980, month: 5, day: 14 }],
      ["07/03/1980", true, { year: 1980, month: 3, day: 7 }],
      ["07/03/1980", false, { year: 1980, month: 7, day: 3 }],
      ["5/14/80", false, { year: 1980, month: 5, day: 14 }],
      ["14 May 1980", false, { year: 1980, month: 5, day: 14 }],
      ["14-May-80", false, { year: 1980, month: 5, day: 14 }],
      ["May 14, 1980", false, { year: 1980, month: 5, day: 14 }],
      ["September 3rd", false, { year: null, month: 9, day: 3 }],
      ["3 Sept", false, { year: null, month: 9, day: 3 }],
      ["--05-14", false, { year: null, month: 5, day: 14 }],
      ["1980-05-14 00:00:00", false, { year: 1980, month: 5, day: 14 }],
    ];
    for (const [text, dmy, expected] of cases) expect(parseBirthdayCell(text, dmy), text).toEqual(expected);
  });

  it("a date that cannot exist is not stored; a placeholder year is no year", () => {
    expect(parseBirthdayCell("1980-13-05", false)).toBeUndefined(); // month 13
    expect(parseBirthdayCell("31/02/1980", true)).toBeUndefined();
    expect(parseBirthdayCell("0/0/00", false)).toBeUndefined(); // Outlook's "none"
    expect(parseBirthdayCell("29/02/1981", true)).toBeUndefined(); // not a leap year
    expect(parseBirthdayCell("29/02/1980", true)).toEqual({ year: 1980, month: 2, day: 29 });
    expect(parseBirthdayCell("someday", false)).toBeUndefined();
    // Apple writes 1604 for "the year was not given"; some exports write 1900.
    expect(saneBirthday({ year: 1604, month: 5, day: 14 })).toEqual({ year: null, month: 5, day: 14 });
    expect(saneBirthday({ year: 1900, month: 5, day: 14 })).toEqual({ year: null, month: 5, day: 14 });
    expect(saneBirthday({ year: 2999, month: 5, day: 14 })).toEqual({ year: null, month: 5, day: 14 });
  });

  it("finds every address in a cell", () => {
    expect(emailsInCell("ana@example.com; ana.silva@work.example")).toEqual(["ana@example.com", "ana.silva@work.example"]);
    expect(emailsInCell("ana@example.com, ana@example.com")).toEqual(["ana@example.com"]);
    expect(emailsInCell("ana@example.com ::: a.silva@work.example")).toEqual(["ana@example.com", "a.silva@work.example"]);
    expect(emailsInCell("Ana Silva <ana@example.com>")).toEqual(["ana@example.com"]);
    expect(emailsInCell("ana@example.com\nana@home.example.")).toEqual(["ana@example.com", "ana@home.example"]);
    expect(emailsInCell("n/a")).toEqual([]);
    const [row] = applyMapping(["Email", "Phone"], [["a@x.example; b@y.example", "+44 20 7946 0000; n/a ::: +44 7700 900123"]], ["email", "phone"]);
    expect(row.emails).toEqual([{ email: "a@x.example" }, { email: "b@y.example" }]);
    expect(row.phones).toEqual([{ phone: "+44 20 7946 0000" }, { phone: "+44 7700 900123" }]);
  });
});

describe("I8 — a vCard from Android or Outlook (2.1, quoted-printable)", () => {
  const card = [
    "BEGIN:VCARD",
    "VERSION:2.1",
    "N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:M=C3=BCller;Jos=C3=A9;;;",
    "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Jos=C3=A9 M=C3=BCller",
    "ORG;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Cr=C3=A9dit Agricole=3B Paris",
    "TEL;CELL:+33 6 00 00 00 03",
    "EMAIL;INTERNET:jose@example.com",
    "NOTE;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Rencontr=C3=A9 =C3=A0 Lyon, aime le caf=C3=A9 et parle de =",
    "ses enfants=0AAppeler en septembre",
    "BDAY:16040514",
    "END:VCARD",
    "BEGIN:VCARD",
    "VERSION:2.1",
    "N;CHARSET=ISO-8859-1;ENCODING=QUOTED-PRINTABLE:Bront=EB;Zo=EB",
    "END:VCARD",
  ].join("\r\n");

  it("keeps the name, the company, a long note and the rest of the card", () => {
    const [jose, zoe] = parseVcards(card);
    // Before: every quoted-printable line was skipped — no name at all.
    expect(jose).toMatchObject({
      firstName: "José",
      lastName: "Müller",
      fullName: "José Müller",
      company: "Crédit Agricole; Paris", // an encoded ";" is text, not a separator
      bio: "Rencontré à Lyon, aime le café et parle de ses enfants\nAppeler en septembre",
      emails: [{ email: "jose@example.com", label: "internet" }],
      phones: [{ phone: "+33 6 00 00 00 03", label: "cell" }],
      birthday: { year: null, month: 5, day: 14 }, // 1604 is Apple's "no year"
    });
    expect(zoe).toMatchObject({ firstName: "Zoë", lastName: "Brontë" });
  });

  it("3.0 and 4.0 cards read as before, and an impossible birthday is left out", () => {
    const rows = parseVcards(fs.readFileSync(path.join(__dirname, "../../fixtures/contacts.vcf"), "utf8"));
    expect(rows.length).toBeGreaterThan(0);
    expect(parseVcards("BEGIN:VCARD\nFN:Ana Silva\nBDAY:1990-13-40\nEND:VCARD\n")[0].birthday).toBeUndefined();
    expect(parseVcards("BEGIN:VCARD\nFN:Ana Silva\nBDAY:1990-03-14T00:00:00Z\nEND:VCARD\n")[0].birthday).toEqual({ year: 1990, month: 3, day: 14 });
  });
});

describe("I3 — a LinkedIn export without Profile.csv", () => {
  const messages = fs.readFileSync(path.join(__dirname, "../../fixtures/linkedin/messages.csv"), "utf8");

  it("works out whose export it is from the one person in every conversation", () => {
    const owner = inferOwnerFromMessages(parseCsv(messages));
    const named = parseProfileOwnerName(fs.readFileSync(path.join(__dirname, "../../fixtures/linkedin/Profile.csv"), "utf8"));
    expect(named).not.toBeNull();
    expect(owner).toBe(named);
    // With the name known, the result is the same as when Profile.csv gave it.
    expect(parseMessages(messages, null)).toEqual(parseMessages(messages, owner));
    const directions = parseMessages(messages, null).map((m) => m.direction);
    expect(directions).toContain("outbound");
    expect(directions).toContain("inbound");
  });

  it("does not guess when it cannot tell", () => {
    const one = "CONVERSATION ID,FROM,TO,DATE,CONTENT\nc1,Ana Silva,Ben Hart,2026-07-30 09:15:22 UTC,hi\nc1,Ben Hart,Ana Silva,2026-07-30 09:16:22 UTC,hello\n";
    expect(inferOwnerFromMessages(parseCsv(one))).toBeNull();
  });
});

describe("I1 — could two names be one person?", () => {
  const n = (firstName: string | null, lastName: string | null = null) => ({ firstName, lastName });
  it("different first names are different people, whatever they share", () => {
    expect(couldBeSamePerson(n("Alice", "Martin"), n("Bob", "Martin"))).toBe(false);
    expect(couldBeSamePerson(n("Alice"), n("Bob"))).toBe(false);
  });
  it("the same name, a short form, an initial or a missing name are compatible", () => {
    expect(couldBeSamePerson(n("Katherine", "Johnson"), n("Kate", "Johnson"))).toBe(true);
    expect(couldBeSamePerson(n("José", "Müller"), n("jose", "MULLER"))).toBe(true);
    expect(couldBeSamePerson(n("A.", "Silva"), n("Ana", "Silva"))).toBe(true);
    expect(couldBeSamePerson(n("Ben", "Hart"), n("Benjamin", "Hart"))).toBe(true);
    // A shared address is strong evidence: another spelling, or the same initial and family name.
    expect(couldBeSamePerson(n("Nadia", "Bulkone"), n("Nadya", "Bulkone"))).toBe(true);
    expect(couldBeSamePerson(n("Piotr", "Nowak"), n("Peter", "Nowak"))).toBe(true);
    expect(couldBeSamePerson(n("John", "Smith"), n("Mary", "Smith"))).toBe(false); // a couple's mailbox
    expect(couldBeSamePerson(n("Piotr", "Nowak"), n("Peter", "Keller"))).toBe(false);
    expect(couldBeSamePerson(n(null), n("Ana", "Silva"))).toBe(true);
    expect(couldBeSamePerson(n("Ana", "Silva"), n("Ana", "Costa"))).toBe(true); // a shared address: a changed surname
    expect(couldBeSamePerson(n("Mary Jane", "Watson"), n("Mary", "Watson"))).toBe(true);
  });
  it("a shared number asks more: two Johns behind one switchboard are two people", () => {
    expect(couldBeSamePerson(n("John", "Smith"), n("John", "Doe"), true)).toBe(false);
    expect(couldBeSamePerson(n("Ana", "Silva"), n("Ana", "Silva-Costa"), true)).toBe(true);
    expect(couldBeSamePerson(n("Ana"), n("Ana", "Silva"), true)).toBe(true);
    expect(couldBeSamePerson(n("Uma", "Patel"), n("U", "P"), true)).toBe(true);
    // Brothers on a family landline: the same initial is not enough for a number.
    expect(couldBeSamePerson(n("Paul", "Smith"), n("Peter", "Smith"), true)).toBe(false);
  });
});

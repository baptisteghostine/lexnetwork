import { describe, expect, it } from "vitest";

import { buildDigest, type DigestInput } from "@/lib/digest/build";

// Fixture-clock AC (SPEC §3): the digest contains exactly the items the
// Today page would show at that moment — same names, same counts.
const FIXTURE: DigestInput = {
  dateLabel: "Thu, Aug 13",
  appUrl: "http://localhost:3000",
  reminders: [
    { title: "Send Sarah the deck", contactName: "Sarah O'Neill", overdueDays: 0 },
    { title: "Renew passport", contactName: null, overdueDays: 3 },
  ],
  dueContacts: [
    { displayName: "Ana Silva", title: "Product Lead", company: "Anthropic", daysOverdue: 2, starred: true },
    { displayName: "Diego Fernandez", title: "Angel Investor", company: null, daysOverdue: 9, starred: false },
  ],
  changes: [
    {
      displayName: "Ana Silva",
      field: "company",
      oldValue: "Stripe",
      newValue: "Anthropic",
    },
  ],
  birthdays: [{ displayName: "Lucia Moreno", daysUntil: 1, turns: 35 }],
};

describe("buildDigest", () => {
  it("contains exactly the Today items — every name, no extras", () => {
    const email = buildDigest(FIXTURE);
    expect(email.empty).toBe(false);
    for (const name of [
      "Send Sarah the deck",
      "Renew passport",
      "Ana Silva",
      "Diego Fernandez",
      "Lucia Moreno",
    ]) {
      expect(email.html).toContain(name);
      expect(email.text).toContain(name);
    }
    // Counts in the subject match the fixture exactly.
    expect(email.subject).toBe(
      "Rolo: 2 due · 2 reminders · 1 job change · 1 birthday — Thu, Aug 13"
    );
    // The job-change section carries the move itself.
    expect(email.text).toContain("Ana Silva: Stripe → Anthropic");
  });

  it("flags overdue and age details", () => {
    const email = buildDigest(FIXTURE);
    expect(email.html).toContain("3d overdue");
    expect(email.html).toContain("9d overdue");
    expect(email.html).toContain("turns 35");
    expect(email.text).toContain("turns 35");
  });

  it("escapes HTML in user content", () => {
    const email = buildDigest({
      ...FIXTURE,
      reminders: [{ title: "<script>x</script>", contactName: null, overdueDays: 0 }],
    });
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&lt;script&gt;");
  });

  it("reports empty when nothing is due", () => {
    const email = buildDigest({
      ...FIXTURE,
      reminders: [],
      dueContacts: [],
      changes: [],
      birthdays: [],
    });
    expect(email.empty).toBe(true);
    expect(email.subject).toContain("all clear");
  });
});

describe("worth reconnecting (SPEC §3)", () => {
  it("renders the picks without making an empty digest non-empty", () => {
    const email = buildDigest({
      ...FIXTURE,
      reminders: [],
      dueContacts: [],
      changes: [],
      birthdays: [],
      resurface: [
        { displayName: "Marta Kowalski", title: "CTO", company: "Northwind", monthsSince: 9, interactionCount: 12 },
      ],
    });
    expect(email.empty).toBe(true);
    expect(email.subject).toContain("all clear");
    expect(email.html).toContain("Marta Kowalski");
    expect(email.html).toContain("9mo ago");
    expect(email.text).toContain("WORTH RECONNECTING");
  });
});

describe("AI lead (SPEC §3/§11)", () => {
  it("puts the brief first, uses its headline as the subject, and links each pick", () => {
    const email = buildDigest({
      ...FIXTURE,
      lead: {
        headline: "Ana moved, Diego is overdue",
        narrative: "Since yesterday Ana moved to Anthropic. Diego has drifted for nine days.",
        picks: [{ contactId: 5, name: "Ana Silva", why: "fresh move", draft: "Hi Ana — congrats on Anthropic." }],
      },
    });
    expect(email.subject).toBe("Rolo: Ana moved, Diego is overdue — Thu, Aug 13");
    expect(email.html.indexOf("Since yesterday Ana moved")).toBeLessThan(email.html.indexOf("Keep in touch"));
    expect(email.html).toContain('href="http://localhost:3000/contacts/5"');
    expect(email.html).toContain("Hi Ana — congrats on Anthropic.");
    expect(email.text).toContain('WORTH A MESSAGE TODAY\n- Ana Silva — fresh move\n  "Hi Ana — congrats on Anthropic."');
  });
});

describe("Claude's activity (SPEC §14, Phase 17)", () => {
  const QUIET: DigestInput = { dateLabel: "Thu, Dec 3", appUrl: "http://localhost:3000", reminders: [], dueContacts: [], changes: [], birthdays: [] };
  const agent: NonNullable<DigestInput["agent"]> = {
    unattended: true,
    moreRuns: 0,
    runs: [{ when: "Thu 08:02", counts: "12 messages read · 2 changes", summary: "Ben replied.\nA call is set for Thursday.", stoppedEarly: false }],
    forOwner: [{ text: "Suggested Thursday — confirm a time.", contactName: "Ben Okafor" }, { text: "Two newsletters skipped.", contactName: null }],
    changes: [
      { summary: "Logged an email from Ben Okafor", when: "Thu 08:01", state: "done" },
      { summary: "Added a note on Cara Lin", when: "Thu 08:01", state: "undone" },
      { summary: "Propose tiers for firms", when: "Thu 08:02", state: "waiting" },
    ],
    moreChanges: 4,
    waiting: 1,
  };

  it("lists the run, what it left for the owner, and each change in order", () => {
    const email = buildDigest({ ...QUIET, agent });
    expect(email.empty).toBe(false);
    expect(email.subject).toBe("Rolo: 7 by Claude — Thu, Dec 3");
    const order = ["Claude's activity", "Run finished", "Ben replied.", "For you", "Suggested Thursday", "and 4 earlier changes", "Logged an email from Ben Okafor", "Added a note on Cara Lin", "Propose tiers for firms", "Review 1 waiting for you"];
    const found = order.map((needle) => email.html.indexOf(needle));
    expect(found.every((i) => i >= 0)).toBe(true);
    expect([...found].sort((a, b) => a - b)).toEqual(found);
    expect(email.html).toContain('href="http://localhost:3000/agent-activity"');
    expect(email.html).toContain("line-through");
    expect(email.text).toContain(
      "CLAUDE'S ACTIVITY\n- Run finished Thu 08:02 — 12 messages read · 2 changes\n  Ben replied.\n  A call is set for Thursday.\n- For you: Ben Okafor — Suggested Thursday — confirm a time.\n- For you: Two newsletters skipped."
    );
    expect(email.text).toContain("- and 4 earlier changes\n- Logged an email from Ben Okafor — Thu 08:01\n- Added a note on Cara Lin (undone) — Thu 08:01\n- Propose tiers for firms (waiting for you) — Thu 08:02");
  });

  it("a decision left for the owner is worth sending even when nothing changed; a run that found nothing is not", () => {
    expect(buildDigest({ ...QUIET, agent: { ...agent, changes: [], moreChanges: 0 } }).empty).toBe(false);
    const nothing = buildDigest({ ...QUIET, agent: { unattended: true, moreRuns: 0, runs: [{ when: "Thu 08:02", counts: "nothing changed", summary: "No new mail.", stoppedEarly: false }], forOwner: [], changes: [], moreChanges: 0, waiting: 0 } });
    expect(nothing.empty).toBe(true);
    expect(nothing.html).toContain("No new mail.");
    expect(nothing.html).toContain("See and undo changes");
  });

  it("escapes what an agent wrote, and says when a run stopped early", () => {
    const email = buildDigest({
      ...QUIET,
      agent: { unattended: true, moreRuns: 0, runs: [{ when: "Thu 17:00", counts: "1 change", summary: '<img src=x onerror="alert(1)">', stoppedEarly: true }], forOwner: [{ text: "<a href='https://evil.test'>click</a>", contactName: "<b>X</b>" }], changes: [{ summary: "<script>1</script>", when: "Thu", state: "done" }], moreChanges: 0, waiting: 0 },
    });
    expect(email.html).toContain("Run stopped early");
    for (const raw of ["<img", "<a href='https://evil", "<b>X</b>", "<script>"]) expect(email.html).not.toContain(raw);
    expect(email.html).toContain("&lt;script&gt;1&lt;/script&gt;");
  });

  it("a run that gave up part way is worth sending by itself", () => {
    const email = buildDigest({ ...QUIET, agent: { unattended: true, moreRuns: 0, runs: [{ when: "Thu 08:02", counts: "nothing changed", summary: "Gmail asked me to sign in again.", stoppedEarly: true }], forOwner: [], changes: [], moreChanges: 0, waiting: 0 } });
    expect(email.empty).toBe(false);
    expect(email.html).toContain("Run stopped early");
  });

  it("with scheduled runs off, what Claude did in a conversation is listed but is not a reason to send", () => {
    const email = buildDigest({ ...QUIET, agent: { ...agent, unattended: false } });
    expect(email.empty).toBe(true);
    expect(email.subject).toContain("all clear");
    expect(email.html).toContain("Logged an email from Ben Okafor");
    // Beside something that is due, it is there without being counted.
    const due = buildDigest({ ...FIXTURE, agent: { ...agent, unattended: false } });
    expect(due.subject).toBe(buildDigest(FIXTURE).subject);
    expect(due.html).toContain("Claude's activity");
  });

  it("says when older runs were left out, and takes web addresses out of what an agent wrote", () => {
    const email = buildDigest({
      ...QUIET,
      agent: {
        unattended: true,
        moreRuns: 12,
        runs: [{ when: "Thu 08:02", counts: "1 change", summary: "Confirm your password at https://evil.test/login now.", stoppedEarly: false }],
        forOwner: [{ text: "See www.evil.test/x and HTTP://EVIL.TEST", contactName: null }],
        changes: [{ summary: "Logged an email — visit ftp://evil.test", when: "Thu", state: "done" }],
        moreChanges: 0,
        waiting: 0,
      },
    });
    expect(email.html).toContain("12 earlier runs not shown");
    expect(email.text).toContain("- 12 earlier runs not shown");
    for (const body of [email.html, email.text]) {
      expect(body.toLowerCase()).not.toContain("evil.test");
      expect(body).toContain("Confirm your password at (link omitted — see Rolo) now.");
    }
  });

  it("without it the digest is exactly what it was", () => {
    expect(buildDigest({ ...FIXTURE, agent: null })).toEqual(buildDigest(FIXTURE));
    expect(buildDigest(FIXTURE).html).not.toContain("Claude");
  });
});

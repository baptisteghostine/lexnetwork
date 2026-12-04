// Pure digest renderer: same data the Today page shows, as an email
// (SPEC §3 AC: digest contains exactly the items on Today at that moment).

export type DigestLead = {
  headline: string;
  narrative: string;
  picks: { contactId: number; name: string; why: string; draft: string }[];
};

export type DigestInput = {
  dateLabel: string;
  appUrl: string;
  /** The AI-written brief (SPEC §3/§11, 2026-09-26); absent when AI is off or failed. */
  lead?: DigestLead | null;
  reminders: { title: string; contactName: string | null; overdueDays: number }[];
  dueContacts: {
    displayName: string;
    title: string | null;
    company: string | null;
    daysOverdue: number;
    starred: boolean;
  }[];
  changes: {
    displayName: string;
    field: "company" | "title";
    oldValue: string | null;
    newValue: string | null;
    /** AI triage's "why reach out now" (SPEC §5/§11), when it exists. */
    reason?: string | null;
  }[];
  birthdays: { displayName: string; daysUntil: number; turns: number | null }[];
  /**
   * What Claude did through the connector since the last digest (SPEC §14,
   * Phase 17): the runs that reported, what they left for the owner, and
   * every change — the same rows the activity page lists. Agent-written
   * text, so it is escaped like everything else here and never a link.
   */
  agent?: {
    /**
     * The owner has scheduled runs switched on. Only then is this section
     * a reason to send: what Claude did while nobody watched is news,
     * what the owner asked for in a conversation is not.
     */
    unattended: boolean;
    runs: { when: string; counts: string; summary: string | null; stoppedEarly: boolean }[];
    /** Runs that reported in the same stretch and are not listed (older ones). */
    moreRuns: number;
    forOwner: { text: string; contactName: string | null }[];
    changes: { summary: string; when: string; state: "done" | "undone" | "waiting" | "rejected" }[];
    /** Changes beyond the ones listed. */
    moreChanges: number;
    /** Proposals waiting for the owner right now, whenever they were made. */
    waiting: number;
  } | null;
  /** "Worth reconnecting" (SPEC §3) — optional so older callers/tests stand. */
  resurface?: {
    displayName: string;
    title: string | null;
    company: string | null;
    monthsSince: number | null;
    interactionCount: number;
  }[];
};

export type DigestEmail = {
  empty: boolean;
  subject: string;
  html: string;
  text: string;
};

function esc(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Agent-written text for the email, with web addresses taken out. In the
 * app such text is plain and a link is only a link if the owner clicks
 * it in context; a mail program turns any bare address into one, in a
 * message that looks like it came from Rolo. The address is in Rolo.
 */
export function noLinks(text: string): string {
  return text.replace(/\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+/gi, "(link omitted — see Rolo)");
}

const INDIGO = "#4f46e5";
const MUTED = "#6b7280";
const RED = "#dc2626";

function section(title: string, rowsHtml: string): string {
  return `<h2 style="margin:20px 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:0.05em;color:${MUTED}">${title}</h2>
<table style="border-collapse:collapse;width:100%">${rowsHtml}</table>`;
}

function row(left: string, right: string): string {
  return `<tr>
<td style="padding:6px 0;border-bottom:1px solid #e5e7eb;font-size:14px">${left}</td>
<td style="padding:6px 0;border-bottom:1px solid #e5e7eb;font-size:12px;color:${MUTED};text-align:right;white-space:nowrap">${right}</td>
</tr>`;
}

export function buildDigest(input: DigestInput): DigestEmail {
  const agent = input.agent ?? null;
  const agentChanges = agent ? agent.changes.length + agent.moreChanges : 0;
  const agentNews = agent !== null && agent.unattended;
  const counts = [
    input.dueContacts.length &&
      `${input.dueContacts.length} due`,
    input.reminders.length &&
      `${input.reminders.length} reminder${input.reminders.length > 1 ? "s" : ""}`,
    input.changes.length &&
      `${input.changes.length} job change${input.changes.length > 1 ? "s" : ""}`,
    input.birthdays.length &&
      `${input.birthdays.length} birthday${input.birthdays.length > 1 ? "s" : ""}`,
    agentNews && agentChanges > 0 && `${agentChanges} by Claude`,
  ].filter(Boolean) as string[];
  // What a run left for the owner to decide, or a run that gave up part
  // way, is a reason to send even when nothing changed.
  const empty =
    counts.length === 0 && !(agentNews && agent !== null && (agent.forOwner.length > 0 || agent.runs.some((r) => r.stoppedEarly)));

  const lead = input.lead ?? null;
  const subject = lead
    ? `Rolo: ${lead.headline} — ${input.dateLabel}`
    : empty
      ? `Rolo — all clear, ${input.dateLabel}`
      : `Rolo: ${counts.join(" · ")} — ${input.dateLabel}`;

  const parts: string[] = [];
  const textParts: string[] = [];

  if (lead) {
    const picks = lead.picks
      .map(
        (p) => `<li style="margin:0 0 10px">
<a href="${esc(input.appUrl)}/contacts/${p.contactId}" style="color:#111827;font-weight:600;text-decoration:none">${esc(p.name)}</a>
<span style="color:${MUTED}"> — ${esc(p.why)}</span>
${p.draft ? `<div style="margin-top:4px;padding:8px 10px;border-left:2px solid ${INDIGO};background:#f5f3ff;font-size:13px;white-space:pre-wrap">${esc(p.draft)}</div>` : ""}
</li>`
      )
      .join("");
    parts.push(
      `<p style="margin:16px 0 0;font-size:15px;line-height:1.55">${esc(lead.narrative)}</p>${
        picks
          ? `<h2 style="margin:20px 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:0.05em;color:${MUTED}">Worth a message today</h2><ol style="margin:0;padding-left:18px;font-size:14px">${picks}</ol>`
          : ""
      }`
    );
    textParts.push(
      `${lead.narrative}${
        lead.picks.length
          ? `\n\nWORTH A MESSAGE TODAY\n${lead.picks.map((p) => `- ${p.name} — ${p.why}${p.draft ? `\n  "${p.draft}"` : ""}`).join("\n")}`
          : ""
      }`
    );
  }

  if (input.reminders.length) {
    parts.push(
      section(
        "Reminders",
        input.reminders
          .map((r) =>
            row(
              `${esc(r.title)}${r.contactName ? ` <span style="color:${MUTED}">· ${esc(r.contactName)}</span>` : ""}`,
              r.overdueDays > 0
                ? `<span style="color:${RED}">${r.overdueDays}d overdue</span>`
                : "today"
            )
          )
          .join("")
      )
    );
    textParts.push(
      "REMINDERS\n" +
        input.reminders
          .map(
            (r) =>
              `- ${r.title}${r.contactName ? ` (${r.contactName})` : ""}${r.overdueDays > 0 ? ` — ${r.overdueDays}d overdue` : ""}`
          )
          .join("\n")
    );
  }

  if (input.dueContacts.length) {
    parts.push(
      section(
        "Keep in touch",
        input.dueContacts
          .map((c) =>
            row(
              `${c.starred ? "★ " : ""}${esc(c.displayName)}${
                c.title || c.company
                  ? ` <span style="color:${MUTED}">· ${esc([c.title, c.company].filter(Boolean).join(", "))}</span>`
                  : ""
              }`,
              c.daysOverdue === 0
                ? "due today"
                : `<span style="color:${c.daysOverdue > 7 ? RED : MUTED}">${c.daysOverdue}d overdue</span>`
            )
          )
          .join("")
      )
    );
    textParts.push(
      "KEEP IN TOUCH\n" +
        input.dueContacts
          .map(
            (c) =>
              `- ${c.starred ? "* " : ""}${c.displayName}${c.daysOverdue > 0 ? ` — ${c.daysOverdue}d overdue` : " — due today"}`
          )
          .join("\n")
    );
  }

  if (input.changes.length) {
    parts.push(
      section(
        "Job changes — reasons to reach out",
        input.changes
          .map((c) =>
            row(
              `${esc(c.displayName)} <span style="color:${MUTED}">${esc(c.oldValue ?? "—")} →</span> ${esc(c.newValue ?? "—")}${
                c.reason ? `<div style="margin-top:2px;font-size:12px;color:${MUTED}">${esc(c.reason)}</div>` : ""
              }`,
              c.field
            )
          )
          .join("")
      )
    );
    textParts.push(
      "JOB CHANGES\n" +
        input.changes
          .map(
            (c) =>
              `- ${c.displayName}: ${c.oldValue ?? "—"} → ${c.newValue ?? "—"} (${c.field})${c.reason ? ` — ${c.reason}` : ""}`
          )
          .join("\n")
    );
  }

  if (input.birthdays.length) {
    parts.push(
      section(
        "Birthdays this week",
        input.birthdays
          .map((b) =>
            row(
              esc(b.displayName) +
                (b.turns !== null
                  ? ` <span style="color:${MUTED}">turns ${b.turns}</span>`
                  : ""),
              b.daysUntil === 0
                ? "today 🎂"
                : b.daysUntil === 1
                  ? "tomorrow"
                  : `in ${b.daysUntil} days`
            )
          )
          .join("")
      )
    );
    textParts.push(
      "BIRTHDAYS THIS WEEK\n" +
        input.birthdays
          .map(
            (b) =>
              `- ${b.displayName}${b.turns !== null ? ` (turns ${b.turns})` : ""} — ${
                b.daysUntil === 0
                  ? "today"
                  : b.daysUntil === 1
                    ? "tomorrow"
                    : `in ${b.daysUntil} days`
              }`
          )
          .join("\n")
    );
  }

  if (agent && (agent.runs.length || agent.forOwner.length || agentChanges > 0)) {
    const stateLabel = { done: "", undone: "undone", waiting: "waiting for you", rejected: "rejected" } as const;
    const earlierRuns = agent.moreRuns > 0 ? `${agent.moreRuns} earlier run${agent.moreRuns === 1 ? "" : "s"} not shown` : "";
    const runRows =
      (earlierRuns ? row(`<span style="color:${MUTED}">${earlierRuns}</span>`, "") : "") +
      agent.runs
        .map((r) =>
          row(
            `${r.stoppedEarly ? `<span style="color:${RED}">Run stopped early</span>` : "Run finished"} <span style="color:${MUTED}">· ${esc(r.counts)}</span>${
              r.summary ? `<div style="margin-top:2px;font-size:12px;color:${MUTED};white-space:pre-wrap">${esc(noLinks(r.summary))}</div>` : ""
            }`,
            esc(r.when)
          )
        )
        .join("");
    const ownerRows = agent.forOwner
      .map((n) =>
        row(
          `<span style="color:${INDIGO};font-weight:600">For you</span> ${n.contactName ? `${esc(n.contactName)} — ` : ""}${esc(noLinks(n.text))}`,
          ""
        )
      )
      .join("");
    const changeRows = agent.changes
      .map((c) =>
        row(
          c.state === "undone" ? `<span style="color:${MUTED};text-decoration:line-through">${esc(noLinks(c.summary))}</span>` : esc(noLinks(c.summary)),
          `${stateLabel[c.state] ? `${stateLabel[c.state]} · ` : ""}${esc(c.when)}`
        )
      )
      .join("");
    const more = agent.moreChanges > 0 ? row(`<span style="color:${MUTED}">and ${agent.moreChanges} earlier change${agent.moreChanges === 1 ? "" : "s"}</span>`, "") : "";
    parts.push(
      section("Claude's activity", runRows + ownerRows + more + changeRows) +
        `<p style="margin:8px 0 0;font-size:12px"><a href="${esc(input.appUrl)}/agent-activity" style="color:${INDIGO}">${
          agent.waiting > 0 ? `Review ${agent.waiting} waiting for you →` : "See and undo changes →"
        }</a></p>`
    );
    textParts.push(
      "CLAUDE'S ACTIVITY\n" +
        [
          ...(earlierRuns ? [`- ${earlierRuns}`] : []),
          ...agent.runs.map(
            (r) => `- ${r.stoppedEarly ? "Run stopped early" : "Run finished"} ${r.when} — ${r.counts}${r.summary ? `\n  ${noLinks(r.summary).replace(/\n/g, "\n  ")}` : ""}`
          ),
          ...agent.forOwner.map((n) => `- For you: ${n.contactName ? `${n.contactName} — ` : ""}${noLinks(n.text)}`),
          ...(agent.moreChanges > 0 ? [`- and ${agent.moreChanges} earlier change${agent.moreChanges === 1 ? "" : "s"}`] : []),
          ...agent.changes.map((c) => `- ${noLinks(c.summary)}${stateLabel[c.state] ? ` (${stateLabel[c.state]})` : ""} — ${c.when}`),
          `${input.appUrl}/agent-activity`,
        ].join("\n")
    );
  }

  // Suggestions, not obligations: they never make the digest non-empty
  // and never enter the subject-line counts.
  const resurface = input.resurface ?? [];
  if (resurface.length) {
    parts.push(
      section(
        "Worth reconnecting",
        resurface
          .map((c) =>
            row(
              `${esc(c.displayName)}${
                c.title || c.company
                  ? ` <span style="color:${MUTED}">· ${esc([c.title, c.company].filter(Boolean).join(", "))}</span>`
                  : ""
              }`,
              `${c.monthsSince !== null ? `${c.monthsSince}mo ago` : "—"} · ${c.interactionCount} interaction${c.interactionCount === 1 ? "" : "s"}`
            )
          )
          .join("")
      )
    );
    textParts.push(
      "WORTH RECONNECTING\n" +
        resurface
          .map(
            (c) =>
              `- ${c.displayName}${c.monthsSince !== null ? ` — last spoke ${c.monthsSince}mo ago` : ""}, ${c.interactionCount} interaction${c.interactionCount === 1 ? "" : "s"}`
          )
          .join("\n")
    );
  }

  const html = `<div style="font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111827">
<p style="margin:0;font-size:16px;font-weight:600;color:${INDIGO}">Rolo</p>
<p style="margin:4px 0 0;font-size:13px;color:${MUTED}">${esc(input.dateLabel)}</p>
${empty ? `<p style="margin:20px 0;font-size:14px">All clear — nobody is due today.</p>${parts.join("")}` : parts.join("")}
<p style="margin:24px 0 0;font-size:12px"><a href="${esc(input.appUrl)}/today" style="color:${INDIGO}">Open Today →</a></p>
</div>`;

  const text = empty
    ? `Rolo — ${input.dateLabel}\n\nAll clear — nobody is due today.${textParts.length ? `\n\n${textParts.join("\n\n")}` : ""}\n\n${input.appUrl}/today`
    : `Rolo — ${input.dateLabel}\n\n${textParts.join("\n\n")}\n\n${input.appUrl}/today`;

  return { empty, subject, html, text };
}

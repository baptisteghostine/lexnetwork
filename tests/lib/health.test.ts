import { describe, expect, it } from "vitest";

import { buildHealthIssues, failingJobs } from "@/lib/health";

describe("failingJobs", () => {
  it("a dead row is failing only while no later success supersedes it", () => {
    expect(
      failingJobs([
        { kind: "gmail_sync", status: "dead", finishedAt: 100, lastError: "401" },
        { kind: "gmail_sync", status: "success", finishedAt: 200, lastError: null },
      ])
    ).toEqual([]);
    expect(
      failingJobs([
        { kind: "gmail_sync", status: "success", finishedAt: 100, lastError: null },
        { kind: "gmail_sync", status: "dead", finishedAt: 200, lastError: "401" },
      ])
    ).toEqual([{ kind: "gmail_sync", error: "401" }]);
  });

  it("ignores kinds that have no label (backup has its own reader)", () => {
    expect(
      failingJobs([
        { kind: "backup", status: "dead", finishedAt: 1, lastError: "disk" },
        { kind: "ai_batch_tag", status: "dead", finishedAt: 1, lastError: "429" },
      ])
    ).toEqual([]);
  });

  it("reports each failing kind once, in a stable order", () => {
    const out = failingJobs([
      { kind: "network_updates", status: "dead", finishedAt: 5, lastError: "ECONNREFUSED" },
      { kind: "digest", status: "dead", finishedAt: 4, lastError: "ECONNREFUSED" },
      { kind: "digest", status: "dead", finishedAt: 3, lastError: "older" },
    ]);
    expect(out).toEqual([
      { kind: "digest", error: "ECONNREFUSED" },
      { kind: "network_updates", error: "ECONNREFUSED" },
    ]);
  });
});

describe("buildHealthIssues", () => {
  it("is empty when everything is fine", () => {
    expect(
      buildHealthIssues({
        backupFailing: false,
        accounts: [{ provider: "google", status: "active", lastError: null }],
        jobs: [{ kind: "gmail_sync", status: "success", finishedAt: 1, lastError: null }],
      })
    ).toEqual([]);
  });

  it("names a revoked Google account with its reason and where to fix it", () => {
    const issues = buildHealthIssues({
      backupFailing: false,
      accounts: [
        {
          provider: "google",
          status: "revoked",
          lastError: "Google access expired or was revoked — reconnect.",
        },
      ],
      jobs: [],
    });
    expect(issues).toHaveLength(1);
    expect(issues[0].id).toBe("account:google");
    expect(issues[0].href).toBe("/settings?tab=integrations");
    expect(issues[0].message).toContain("Google is disconnected");
    expect(issues[0].message).toContain("Reconnect in Settings");
  });

  it("keeps the backup banner first and bounds long errors", () => {
    const issues = buildHealthIssues({
      backupFailing: true,
      accounts: [],
      jobs: [
        {
          kind: "network_updates",
          status: "dead",
          finishedAt: 1,
          lastError: "x".repeat(500),
        },
      ],
    });
    expect(issues.map((i) => i.id)).toEqual(["backup", "job:network_updates"]);
    expect(issues[1].message.length).toBeLessThan(220);
    expect(issues[1].message).toContain("Network-updates email is failing");
  });
});

describe("Claude's scheduled run", () => {
  const quiet = { backupFailing: false, accounts: [], jobs: [] };

  it("says nothing unless a run is overdue", () => {
    expect(buildHealthIssues(quiet)).toEqual([]);
    expect(buildHealthIssues({ ...quiet, agentRunOverdue: null })).toEqual([]);
  });

  it("names the day it last reported, and where to fix it", () => {
    const [issue] = buildHealthIssues({ ...quiet, agentRunOverdue: { quietSince: "Fri 4 Dec", everRan: true } });
    expect(issue).toMatchObject({ id: "agent-run", href: "/settings?tab=connector" });
    expect(issue.message).toMatch(/has not reported since Fri 4 Dec/);
  });

  it("a task that reports but gives up every time is said to be stopping early, not silent", () => {
    const [issue] = buildHealthIssues({ ...quiet, agentRunOverdue: { quietSince: "Fri 4 Dec", everRan: true, stoppingEarly: true } });
    expect(issue.message).toMatch(/has stopped early every time since Fri 4 Dec/);
    expect(issue.message).not.toMatch(/has not reported/);
  });

  it("before the first run, says it was switched on and never heard from", () => {
    const [issue] = buildHealthIssues({ ...quiet, agentRunOverdue: { quietSince: "Tue 1 Dec", everRan: false } });
    expect(issue.message).toMatch(/switched on Tue 1 Dec and has not reported yet/);
  });
});

import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSignupServer, tidyCode, validName } from "../../fleet/signup.mjs";

// SPEC §19: the sign-up page. It is the one part a stranger can reach,
// so what matters most here is what it cannot do: it only ever leaves a
// two-line request file, and only shows an answer to whoever holds the
// request's own unguessable id.

const CODE = "abcdefgh2345";
let queue: string;
let server: ReturnType<typeof createSignupServer>;
let base: string;
let clock: number;

const requests = () => fs.readdirSync(path.join(queue, "requests")).filter((f) => !f.startsWith("."));
const post = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
  fetch(`${base}/join`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  });
const answer = (id: string, lines: string[]) => fs.writeFileSync(path.join(queue, "results", id), lines.join("\n") + "\n");

async function start(limits: Record<string, number> = {}) {
  server = createSignupServer({ queueDir: queue, domain: "rolo.example", now: () => clock, limits });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(async () => {
  queue = fs.mkdtempSync(path.join(os.tmpdir(), "rolo-signup-"));
  fs.mkdirSync(path.join(queue, "requests"));
  fs.mkdirSync(path.join(queue, "results"));
  clock = Date.UTC(2026, 11, 10, 12);
  await start();
});
afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(queue, { recursive: true, force: true });
});

describe("the form", () => {
  it("is one page with no script, and says what it is for", async () => {
    const res = await fetch(base);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("Get a Rolo of your own");
    expect(html).toContain(".rolo.example");
    expect(html).not.toMatch(/<script/i);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("a proper request becomes a two-line file and a private page to wait on", async () => {
    const res = await post({ code: " ABCD-EFGH-2345 ", name: " Ana " });
    expect(res.status).toBe(303);
    const id = /^\/wait\/([a-f0-9]{32})$/.exec(res.headers.get("location") ?? "")?.[1];
    expect(id).toBeTruthy();
    expect(requests()).toEqual([id]);
    // Capitals, spaces and dashes are how people type a code; the worker gets it clean.
    expect(fs.readFileSync(path.join(queue, "requests", id!), "utf8")).toBe(`${CODE}\nana\n`);

    const waiting = await (await fetch(`${base}/wait/${id}`)).text();
    expect(waiting).toContain("Setting up your Rolo");
    expect(waiting).toContain('http-equiv="refresh"');
  });

  it("says what is wrong with a code or an address in words, and leaves no request", async () => {
    const tooShort = await post({ code: "abc", name: "ana" });
    expect(tooShort.status).toBe(400);
    expect(await tooShort.text()).toContain("twelve letters and numbers");
    for (const name of ["a", "9lives", "Ana Silva", "x--y", "../etc", "ana.ben", "a".repeat(40)]) {
      const res = await post({ code: CODE, name });
      expect(res.status, name).toBe(400);
    }
    expect(await (await post({ code: CODE, name: "admin" })).text()).toContain("kept back");
    expect(requests()).toEqual([]);
  });

  it("shows back what was typed as text, never as markup", async () => {
    const html = await (await post({ code: '"><script>alert(1)</script>', name: "<img src=x onerror=alert(1)>" })).text();
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
  });

  it("refuses anything that is not this form, and anything long", async () => {
    expect((await post({ code: CODE, name: "ana" }, { "content-type": "application/json" })).status).toBe(415);
    expect((await post({ code: CODE, name: "ana", padding: "x".repeat(5000) })).status).toBe(413);
    expect((await fetch(`${base}/join`)).status).toBe(404);
    expect((await fetch(`${base}/requests`)).status).toBe(404);
    expect((await fetch(`${base}/wait/../results`)).status).toBe(404);
    expect(requests()).toEqual([]);
  });
});

describe("limits on guessing and flooding", () => {
  it("one visitor gets a few tries, then waits; another visitor is not held up by them", async () => {
    await new Promise((resolve) => server.close(resolve));
    await start({ perVisitor: 3 });
    const from = (ip: string) => post({ code: "zzzzzzzzzzzz", name: "ana" }, { "x-forwarded-for": `10.0.0.9, ${ip}` });
    for (let i = 0; i < 3; i++) expect((await from("203.0.113.5")).status).toBe(303);
    const blocked = await from("203.0.113.5");
    expect(blocked.status).toBe(429);
    expect(await blocked.text()).toContain("Too many tries");
    expect((await from("203.0.113.77")).status).toBe(303);
    // Ten minutes on, the first visitor may try again.
    clock += 11 * 60_000;
    expect((await from("203.0.113.5")).status).toBe(303);
  });

  it("stops taking requests when the worker is not keeping up, or everyone together is too many", async () => {
    await new Promise((resolve) => server.close(resolve));
    await start({ maxWaiting: 2, perVisitor: 100, overall: 4 });
    expect((await post({ code: CODE, name: "ana" })).status).toBe(303);
    expect((await post({ code: CODE, name: "ben" })).status).toBe(303);
    const full = await post({ code: CODE, name: "cara" });
    expect(full.status).toBe(503);
    expect(requests()).toHaveLength(2);
    for (const f of requests()) fs.rmSync(path.join(queue, "requests", f));
    expect((await post({ code: CODE, name: "cara" })).status).toBe(303);
    expect((await post({ code: CODE, name: "dan" })).status).toBe(429); // the fifth try this hour
  });
});

describe("the answer", () => {
  const ask = async (name = "ana") => /wait\/([a-f0-9]{32})/.exec((await post({ code: CODE, name })).headers.get("location")!)![1];

  it("ready: the address, the setup code, and one link that carries the code to their own Rolo", async () => {
    const id = await ask();
    answer(id, ["status=ready", "name=ana", "code=mnpqrstu2345"]);
    const html = await (await fetch(`${base}/wait/${id}`)).text();
    expect(html).toContain("Your Rolo is ready");
    expect(html).toContain("https://ana.rolo.example");
    expect(html).toContain("mnpqrstu2345");
    expect(html).toContain('href="https://ana.rolo.example/setup?code=mnpqrstu2345"');
    expect(html).not.toContain('http-equiv="refresh"');
  });

  it("refused: says why in words, and that the invitation is not used up", async () => {
    for (const [reason, words] of [["invite", "not one we know"], ["taken", "already someone"], ["full", "Every place"], ["failed", "went wrong"]] as const) {
      const id = await ask(`p${reason}`);
      answer(id, ["status=refused", `reason=${reason}`]);
      expect(await (await fetch(`${base}/wait/${id}`)).text(), reason).toContain(words);
    }
  });

  it("is only for whoever asked: an id nobody was given shows nothing, and a tampered answer is not trusted", async () => {
    answer("f".repeat(32), ["status=ready", "name=ana", "code=mnpqrstu2345"]);
    // Somebody else's id with an answer still shows (the id is the secret) — but an unknown one without is a dead end.
    expect((await fetch(`${base}/wait/${"e".repeat(32)}`)).status).toBe(404);
    const id = await ask();
    answer(id, ["status=ready", 'name=ana"><script>', "code=mnpqrstu2345"]);
    const html = await (await fetch(`${base}/wait/${id}`)).text();
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("Your Rolo is ready");
  });

  it("says so when nothing comes back", async () => {
    const id = await ask();
    clock += 5 * 60_000;
    expect(await (await fetch(`${base}/wait/${id}`)).text()).toContain("taking longer than it should");
  });
});

describe("the same rules as the server script", () => {
  it("names and codes", () => {
    for (const ok of ["ana", "ben-hart", "a1", "x".repeat(31)]) expect(validName(ok), ok).toBe(true);
    for (const bad of ["", "a", "Ana", "1ana", "ana_b", "a--b", "join", "www", "x".repeat(32)]) expect(validName(bad), bad).toBe(false);
    expect(tidyCode(" AbCd-EfGh 2345\n")).toBe("abcdefgh2345");
  });
});

// The Docker build type-checks every test, with only what .dockerignore
// leaves in. Leaving fleet/ out of the image broke the build on the
// server (2026-12-10): this file imports fleet/signup.mjs.
describe("the image build can see what the tests import", () => {
  it(".dockerignore leaves out no folder a test reaches into", () => {
    const ignored = fs
      .readFileSync(path.join(__dirname, "../../.dockerignore"), "utf8")
      .split("\n")
      .map((l) => l.trim().replace(/\/$/, ""))
      .filter((l) => l && !l.startsWith("#") && !l.startsWith("!"));
    for (const folder of ["fleet", "collector", "extension", "scripts", "src", "tests", "e2e"]) {
      expect(ignored, folder).not.toContain(folder);
    }
    // The one file in fleet/ that must never be in an image.
    expect(ignored).toContain("fleet/fleet.env");
  });
});

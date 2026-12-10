import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// SPEC §19: one copy of Rolo per person. The script is exercised against
// a stand-in for Docker (docker-stub.sh), which records what it was asked
// to do. That proves the script's decisions — what it creates, in what
// order, what it refuses, what it never deletes — not that Docker or
// Caddy do what they are told; that part has only been run on a server.

const SCRIPT = path.join(__dirname, "../../fleet/fleet.sh");
const STUB = path.join(__dirname, "docker-stub.sh");
let root: string;
let state: string;

function fleet(args: string[], env: Record<string, string> = {}) {
  const res = spawnSync("bash", [SCRIPT, ...args], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      FLEET_DOCKER: STUB,
      STUB_STATE: state,
      FLEET_ROOT: root,
      FLEET_DOMAIN: "rolo.example",
      FLEET_PROXY: "container",
      FLEET_HEALTH_TRIES: "2",
      FLEET_HEALTH_WAIT: "0",
      GOOGLE_CLIENT_ID: "client-id.apps.example",
      GOOGLE_CLIENT_SECRET: "GOCSPX-operator-secret",
      ...env,
      // Only what is listed here reaches the script — not this process's environment.
    } as unknown as NodeJS.ProcessEnv,
  });
  return { code: res.status, out: res.stdout + res.stderr };
}
const calls = () => (fs.existsSync(path.join(state, "calls.log")) ? fs.readFileSync(path.join(state, "calls.log"), "utf8").trim().split("\n") : []);
const running = (name: string) => (fs.existsSync(path.join(state, `c-rolo-${name}`)) ? fs.readFileSync(path.join(state, `c-rolo-${name}`), "utf8") : null);
const caddyfile = () => fs.readFileSync(path.join(root, "Caddyfile"), "utf8");
const copyEnv = (name: string) => fs.readFileSync(path.join(root, "copies", name, "copy.env"), "utf8");

beforeEach(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "rolo-fleet-"));
  root = path.join(base, "fleet");
  state = path.join(base, "docker");
});
afterEach(() => {
  fs.rmSync(path.dirname(root), { recursive: true, force: true });
});

describe("creating a person's copy", () => {
  it("needs the image first, then makes a container, a private data folder, a setup code and an address", () => {
    expect(fleet(["add", "ana"])).toMatchObject({ code: 1, out: expect.stringMatching(/run: fleet\.sh init/) });
    expect(fleet(["init"]).code).toBe(0);
    const added = fleet(["add", "ana"]);
    expect(added.code).toBe(0);

    const env = copyEnv("ana");
    const code = /ROLO_SETUP_TOKEN=([a-z0-9]{12})\n/.exec(env)?.[1];
    expect(code).toBeTruthy();
    expect(env).toContain("ROLO_HOSTED=1\n");
    expect(env).toContain("ROLO_ALLOWED_ORIGINS=ana.rolo.example\n");
    expect(env).toContain("GOOGLE_CLIENT_ID=client-id.apps.example\n");
    // Readable by its owner only: it holds the setup code and the client secret.
    expect(fs.statSync(path.join(root, "copies", "ana", "copy.env")).mode & 0o077).toBe(0);
    expect(fs.existsSync(path.join(root, "copies", "ana", "data"))).toBe(true);

    const run = calls().find((c) => c.startsWith("run ") && c.includes("--name rolo-ana"))!;
    expect(run).toContain(`-v ${root}/copies/ana/data:/app/data`);
    expect(run).toContain("--network rolo-fleet");
    expect(run).toContain("--memory 512m");
    expect(run).toMatch(/rolo-fleet:current$/);
    // No port of its own on the server, and no secret on the command line.
    expect(run).not.toMatch(/ -p /);
    expect(run).not.toContain("GOCSPX");
    expect(run).not.toContain(code!);

    expect(caddyfile()).toContain("ana.rolo.example {\n");
    expect(caddyfile()).toContain("reverse_proxy rolo-ana:3000");
    expect(calls().at(-1)).toBe("exec rolo-fleet-proxy caddy reload --config /etc/caddy/Caddyfile");

    // What the operator is told to pass on, and to do at Google.
    expect(added.out).toContain("Address:     https://ana.rolo.example");
    expect(added.out).toContain(`Setup code:  ${code}`);
    expect(added.out).toContain("https://ana.rolo.example/api/google/callback");
  });

  it("gives every copy its own code and refuses a name that is taken or cannot be an address", () => {
    fleet(["init"]);
    fleet(["add", "ana"]);
    fleet(["add", "ben-hart"]);
    const code = (n: string) => /ROLO_SETUP_TOKEN=(.+)/.exec(copyEnv(n))![1];
    expect(code("ana")).not.toBe(code("ben-hart"));
    expect(fleet(["add", "ana"])).toMatchObject({ code: 1, out: expect.stringMatching(/already a copy called 'ana'/) });
    for (const bad of ["Ana", "a", "9lives", "www", "admin", "x--y", "../etc", "ana.ben", "ana ben", ""]) {
      const res = fleet(["add", bad]);
      expect(res.code, bad).not.toBe(0);
    }
    expect(fs.readdirSync(path.join(root, "copies")).sort()).toEqual(["ana", "ben-hart"]);
  });

  it("says so when a copy does not come up, instead of handing out its address", () => {
    fleet(["init"]);
    fs.writeFileSync(path.join(state, "unhealthy"), "ana:current\n");
    const res = fleet(["add", "ana"]);
    expect(res.code).toBe(1);
    expect(res.out).toMatch(/did not come up/);
    expect(res.out).not.toMatch(/Setup code/);
  });
});

describe("upgrading", () => {
  beforeEach(() => {
    fleet(["init"]);
    for (const name of ["ana", "ben", "cara"]) {
      fleet(["add", name]);
      fs.writeFileSync(path.join(root, "copies", name, "data", "rolo.db"), `database of ${name}`);
    }
  });

  it("goes one copy at a time and only then makes the new version the one in use", () => {
    const res = fleet(["upgrade"]);
    expect(res).toMatchObject({ code: 0, out: expect.stringMatching(/Upgraded 3\./) });
    expect(["ana", "ben", "cara"].map(running)).toEqual(["next", "next", "next"]);
    expect(calls().at(-1)).toBe("tag rolo-fleet:next rolo-fleet:current");
    // Each database was copied aside while its copy was stopped.
    for (const name of ["ana", "ben", "cara"]) {
      const kept = fs.readdirSync(path.join(root, "copies", name, "data", "backups"));
      expect(kept).toHaveLength(1);
      expect(fs.readFileSync(path.join(root, "copies", name, "data", "backups", kept[0]), "utf8")).toBe(`database of ${name}`);
    }
  });

  it("stops at the first copy that does not come up, puts that one back, and leaves the rest alone", () => {
    fs.writeFileSync(path.join(state, "unhealthy"), "ben:next\n");
    const res = fleet(["upgrade"]);
    expect(res.code).toBe(1);
    expect(res.out).toMatch(/back on the old version and answering/);
    expect(res.out).toMatch(/stopped at 'ben' after upgrading 1/);
    expect(["ana", "ben", "cara"].map(running)).toEqual(["next", "current", "current"]);
    // cara was never stopped, and the new image is not what new copies get.
    expect(calls().some((c) => c === "stop rolo-cara")).toBe(false);
    expect(calls().some((c) => c.startsWith("tag "))).toBe(false);
  });
});

describe("removing and backing up", () => {
  it("remove stops the copy and sets its data aside — it deletes nothing", () => {
    fleet(["init"]);
    fleet(["add", "ana"]);
    fleet(["add", "ben"]);
    fs.writeFileSync(path.join(root, "copies", "ana", "data", "rolo.db"), "everything ana has");
    const res = fleet(["remove", "ana"]);
    expect(res.code).toBe(0);
    expect(running("ana")).toBeNull();
    expect(fs.existsSync(path.join(root, "copies", "ana"))).toBe(false);
    const aside = fs.readdirSync(path.join(root, "removed"));
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(path.join(root, "removed", aside[0], "data", "rolo.db"), "utf8")).toBe("everything ana has");
    expect(caddyfile()).not.toContain("ana.rolo.example");
    expect(caddyfile()).toContain("ben.rolo.example");
    expect(fleet(["remove", "nobody"])).toMatchObject({ code: 1, out: expect.stringMatching(/no copy called 'nobody'/) });
  });

  it("backup packs the nightly database files, the attachments and the key — not the database in use", () => {
    fleet(["init"]);
    fleet(["add", "ana"]);
    const data = path.join(root, "copies", "ana", "data");
    fs.mkdirSync(path.join(data, "backups"));
    fs.mkdirSync(path.join(data, "attachments"));
    fs.writeFileSync(path.join(data, "backups", "rolo-20261209.db"), "last night");
    fs.writeFileSync(path.join(data, "attachments", "note.pdf"), "a file");
    fs.writeFileSync(path.join(data, "secret.key"), "the key");
    fs.writeFileSync(path.join(data, "rolo.db"), "in use");
    expect(fleet(["backup"]).code).toBe(0);
    const packs = fs.readdirSync(path.join(root, "backups"));
    expect(packs).toHaveLength(1);
    const listing = spawnSync("tar", ["-tzf", path.join(root, "backups", packs[0])], { encoding: "utf8" }).stdout;
    expect(listing).toContain("backups/rolo-20261209.db");
    expect(listing).toContain("attachments/note.pdf");
    expect(listing).toContain("secret.key");
    expect(listing).not.toContain("rolo.db\n");
    expect(fs.statSync(path.join(root, "backups", packs[0])).mode & 0o077).toBe(0);
  });
});

describe("the front door", () => {
  it("can run without certificates for a trial on one machine, and refuses to run without a domain", () => {
    fleet(["init"], { FLEET_TLS: "off" });
    fleet(["add", "ana"], { FLEET_TLS: "off" });
    expect(caddyfile()).toContain("http://ana.rolo.example {");
    expect(fleet(["list"], { FLEET_DOMAIN: "" })).toMatchObject({ code: 1, out: expect.stringMatching(/FLEET_DOMAIN is not set/) });
    const list = fleet(["list"]);
    expect(list.out).toMatch(/ana\s+ana\.rolo\.example\s+running\s+ok/);
  });
});

describe("sharing a server that already runs Caddy for something else", () => {
  let hostCaddyfile: string;
  let reloads: string;
  const OWN_SITE = "myrolo.example {\n\treverse_proxy 127.0.0.1:3000\n}\n";
  const shared = (args: string[], env: Record<string, string> = {}) =>
    fleet(args, {
      FLEET_PROXY: "host",
      FLEET_HOST_CADDYFILE: hostCaddyfile,
      // Stands in for `systemctl reload caddy`: notes that it was asked, and fails on demand.
      FLEET_PROXY_RELOAD: `bash ${reloads}.sh`,
      ...env,
    });

  beforeEach(() => {
    fs.mkdirSync(path.dirname(root), { recursive: true });
    hostCaddyfile = path.join(path.dirname(root), "host-Caddyfile");
    reloads = path.join(path.dirname(root), "reloads");
    fs.writeFileSync(hostCaddyfile, OWN_SITE);
    fs.writeFileSync(`${reloads}.sh`, `echo reload >> ${reloads}\ntest ! -f ${reloads}.fail\n`);
  });

  it("adds one line to the server's Caddyfile, keeps the file as it was beside it, and starts no web server of its own", () => {
    const res = shared(["init"]);
    expect(res.code).toBe(0);
    const now = fs.readFileSync(hostCaddyfile, "utf8");
    expect(now.startsWith(OWN_SITE)).toBe(true); // the owner's own site, untouched
    expect(now).toContain(`import ${root}/Caddyfile\n`);
    expect(fs.readFileSync(`${hostCaddyfile}.before-rolo-fleet`, "utf8")).toBe(OWN_SITE);
    expect(calls().some((c) => c.includes("caddy:2") || c.includes("-p 80:80"))).toBe(false);
    // Running it again adds nothing.
    shared(["init"]);
    expect(fs.readFileSync(hostCaddyfile, "utf8")).toBe(now);
  });

  it("gives each copy a port only this machine can reach, and points the server's Caddy at it", () => {
    shared(["init"]);
    expect(shared(["add", "ana"]).code).toBe(0);
    expect(shared(["add", "ben"]).code).toBe(0);
    const run = (name: string) => calls().find((c) => c.startsWith("run ") && c.includes(`--name rolo-${name}`))!;
    expect(run("ana")).toContain("-p 127.0.0.1:3101:3000");
    expect(run("ben")).toContain("-p 127.0.0.1:3102:3000");
    // Never on every interface, which Docker opens to the internet past a firewall.
    expect(calls().some((c) => / -p (0\.0\.0\.0:)?\d+:3000/.test(c))).toBe(false);
    expect(caddyfile()).toContain("ana.rolo.example {");
    expect(caddyfile()).toContain("reverse_proxy 127.0.0.1:3101");
    expect(caddyfile()).toContain("reverse_proxy 127.0.0.1:3102");
    // Readable by the server's Caddy, which runs as its own user; the copy's settings are not.
    expect(fs.statSync(path.join(root, "Caddyfile")).mode & 0o044).toBe(0o044);
    expect(fs.statSync(path.join(root, "copies", "ana", "copy.env")).mode & 0o077).toBe(0);
    expect(fs.readFileSync(reloads, "utf8").trim().split("\n").length).toBeGreaterThanOrEqual(3);

    // A copy keeps its port through an upgrade, and a new copy never takes one in use.
    shared(["upgrade"]);
    expect(calls().filter((c) => c.startsWith("run ") && c.includes("--name rolo-ana")).at(-1)).toContain("-p 127.0.0.1:3101:3000");
    shared(["remove", "ana"]);
    shared(["add", "cara"]);
    expect(run("cara")).toContain("-p 127.0.0.1:3103:3000");
    expect(caddyfile()).not.toContain("3101");
  });

  it("puts the server's Caddyfile back if Caddy refuses the added line", () => {
    fs.writeFileSync(`${reloads}.fail`, "");
    const res = shared(["init"]);
    expect(res.code).toBe(1);
    expect(res.out).toMatch(/was put back as it was\. Your own site is unaffected/);
    expect(fs.readFileSync(hostCaddyfile, "utf8")).toBe(OWN_SITE);
  });

  it("works out which way to run from whether the server has a Caddyfile", () => {
    // No FLEET_PROXY given: a Caddyfile on the server means Caddy is already there.
    expect(fleet(["init"], { FLEET_PROXY: "", FLEET_HOST_CADDYFILE: hostCaddyfile, FLEET_PROXY_RELOAD: "true" }).out).toMatch(/Using the Caddy already on this server/);
    expect(fleet(["list"], { FLEET_PROXY: "sideways" })).toMatchObject({ code: 1, out: expect.stringMatching(/must be "host" or "container"/) });
  });
});

describe("the sign-up page and its worker", () => {
  let systemd: string;
  let systemctlLog: string;
  const ID = (n: number) => n.toString(16).padStart(32, "0");
  const withSignup = (args: string[], env: Record<string, string> = {}) =>
    fleet(args, { FLEET_SYSTEMD_DIR: systemd, FLEET_SYSTEMCTL: `${systemctlLog}.sh`, ...env });
  const signupDir = () => path.join(root, "signup");
  const ask = (id: string, code: string, name: string) => fs.writeFileSync(path.join(signupDir(), "requests", id), `${code}\n${name}\n`);
  const result = (id: string) => {
    const file = path.join(signupDir(), "results", id);
    if (!fs.existsSync(file)) return null;
    return Object.fromEntries(fs.readFileSync(file, "utf8").trim().split("\n").map((l) => l.split("=") as [string, string]));
  };
  const invite = () => /^ {2}([a-z2-9]{12})$/m.exec(withSignup(["invite"]).out)![1];
  const people = () => (fs.existsSync(path.join(root, "copies")) ? fs.readdirSync(path.join(root, "copies")).sort() : []);

  beforeEach(() => {
    fs.mkdirSync(path.dirname(root), { recursive: true });
    systemd = path.join(path.dirname(root), "systemd");
    systemctlLog = path.join(path.dirname(root), "systemctl");
    fs.writeFileSync(`${systemctlLog}.sh`, `#!/usr/bin/env bash\necho "$*" >> ${systemctlLog}\n`, { mode: 0o755 });
    fleet(["init"]);
    expect(withSignup(["signup-on"]).code).toBe(0);
  });

  it("the page runs as an ordinary user with nothing but its two folders, and can reach no copy, code or Docker", () => {
    const run = calls().find((c) => c.startsWith("run ") && c.includes("--name rolo-fleet-signup"))!;
    expect(run).toContain("--user 1000:1000");
    expect(run).toContain("--read-only");
    expect(run).toContain(`-v ${root}/signup/requests:/queue/requests`);
    expect(run).toContain(`-v ${root}/signup/results:/queue/results:ro`);
    expect(run).toMatch(/signup\.mjs:\/app\/signup\.mjs:ro/);
    expect(run).not.toMatch(/docker\.sock|\/copies|invites|\/used|--privileged/);
    expect(run).toMatch(/node \/app\/signup\.mjs$/);
    // Invitation codes are the server's alone.
    expect(fs.statSync(path.join(signupDir(), "invites")).mode & 0o077).toBe(0);

    expect(caddyfile()).toContain("join.rolo.example {");
    expect(caddyfile()).toContain("max_size 8KB");
    expect(caddyfile()).toContain("reverse_proxy rolo-fleet-signup:3090");

    const unit = fs.readFileSync(path.join(systemd, "rolo-fleet-worker.service"), "utf8");
    expect(unit).toMatch(/ExecStart=.*\/fleet\/fleet\.sh worker\n/);
    expect(unit).toContain("Restart=always");
    expect(fs.readFileSync(systemctlLog, "utf8")).toContain("enable --now rolo-fleet-worker.service");
  });

  it("an invitation and a free address make a Rolo; the code is then spent", () => {
    const code = invite();
    ask(ID(1), code, "ana");
    expect(withSignup(["worker", "--once"]).code).toBe(0);
    expect(people()).toEqual(["ana"]);
    expect(running("ana")).toBe("current");
    const setup = /ROLO_SETUP_TOKEN=(.+)/.exec(copyEnv("ana"))![1];
    expect(result(ID(1))).toEqual({ status: "ready", name: "ana", code: setup });
    expect(setup).not.toBe(code); // the invitation is not the key to the copy
    // The answer holds the setup code: for the page's user only.
    expect(fs.statSync(path.join(signupDir(), "results", ID(1))).mode & 0o377).toBe(0);
    expect(fs.existsSync(path.join(signupDir(), "requests", ID(1)))).toBe(false);
    expect(fs.readFileSync(path.join(signupDir(), "used", code), "utf8")).toMatch(/^ana \d{4}-\d{2}-\d{2}/);
    expect(withSignup(["invites"]).out).toContain(`${code}  →  ana`);

    // Used once: the same code makes nothing more.
    ask(ID(2), code, "ben");
    withSignup(["worker", "--once"]);
    expect(result(ID(2))).toEqual({ status: "refused", reason: "invite" });
    expect(people()).toEqual(["ana"]);
  });

  it("without a real invitation nothing is created and nothing is learned", () => {
    fleet(["add", "ana"]);
    ask(ID(1), "zzzzzzzzzzzz", "ben"); // well-formed, but never issued
    ask(ID(2), "zzzzzzzzzzzz", "ana"); // a taken address: the answer must not say so
    ask(ID(3), "../../etc", "ben");
    withSignup(["worker", "--once"]);
    for (const n of [1, 2, 3]) expect(result(ID(n))).toEqual({ status: "refused", reason: "invite" });
    expect(people()).toEqual(["ana"]);
  });

  it("a taken or unusable address, or a full house, is refused without spending the invitation", () => {
    const code = invite();
    fleet(["add", "ana"]);
    ask(ID(1), code, "ana");
    ask(ID(2), code, "www");
    withSignup(["worker", "--once"]);
    expect(result(ID(1))).toEqual({ status: "refused", reason: "taken" });
    expect(result(ID(2))).toEqual({ status: "refused", reason: "name" });
    ask(ID(3), code, "ben");
    withSignup(["worker", "--once"], { FLEET_MAX_COPIES: "1" });
    expect(result(ID(3))).toEqual({ status: "refused", reason: "full" });
    // Still theirs to use.
    ask(ID(4), code, "ben");
    withSignup(["worker", "--once"]);
    expect(result(ID(4))).toMatchObject({ status: "ready", name: "ben" });
  });

  it("a copy that does not come up is reported as a failure, and the invitation is kept", () => {
    const code = invite();
    fs.writeFileSync(path.join(state, "unhealthy"), "ana:current\n");
    ask(ID(1), code, "ana");
    withSignup(["worker", "--once"]);
    expect(result(ID(1))).toEqual({ status: "refused", reason: "failed" });
    expect(fs.existsSync(path.join(signupDir(), "invites", code))).toBe(true);
    expect(fs.readFileSync(path.join(signupDir(), "worker.log"), "utf8")).toMatch(/could not create 'ana'/);
  });

  it("treats what is in the request folder as hostile: nothing in it is run, followed or trusted", () => {
    const code = invite();
    const req = path.join(signupDir(), "requests");
    const marker = path.join(path.dirname(root), "pwned");
    // A name that is a command, a file that is not a request, a link to somewhere else.
    ask(ID(1), code, `ana$(touch ${marker})`);
    ask(ID(2), code, `ana; touch ${marker}`);
    ask(ID(3), `${code}\`touch ${marker}\``, "ana");
    fs.writeFileSync(path.join(req, "not-a-request"), `${code}\nben\n`);
    const secret = path.join(path.dirname(root), "elsewhere");
    fs.writeFileSync(secret, `${code}\ncara\n`);
    fs.symlinkSync(secret, path.join(req, ID(4)));
    expect(withSignup(["worker", "--once"]).code).toBe(0);

    expect(fs.existsSync(marker)).toBe(false);
    expect(people()).toEqual([]);
    expect(result(ID(1))).toEqual({ status: "refused", reason: "name" });
    expect(result(ID(2))).toEqual({ status: "refused", reason: "name" });
    expect(result(ID(3))).toEqual({ status: "refused", reason: "invite" });
    expect(result(ID(4))).toBeNull(); // the link was thrown away unread…
    expect(fs.readFileSync(secret, "utf8")).toContain("cara"); // …and what it pointed at was not touched
    expect(fs.readdirSync(req)).toEqual([]);
  });

  it("turning it off stops the page and keeps every code and copy", () => {
    const code = invite();
    fleet(["add", "ana"]);
    expect(withSignup(["signup-off"]).code).toBe(0);
    expect(fs.existsSync(path.join(state, "c-rolo-fleet-signup"))).toBe(false);
    expect(caddyfile()).not.toContain("join.rolo.example");
    expect(caddyfile()).toContain("ana.rolo.example");
    expect(fs.existsSync(path.join(signupDir(), "invites", code))).toBe(true);
    expect(fs.readFileSync(systemctlLog, "utf8")).toContain("disable --now rolo-fleet-worker.service");
  });

  it("nobody can be called 'join'", () => {
    expect(fleet(["add", "join"]).code).toBe(1);
  });
});

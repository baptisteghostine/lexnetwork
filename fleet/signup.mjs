// The sign-up page for invited people (SPEC §19, DEPLOY.md "Running Rolo
// for other people"). Someone with an invitation code picks an address
// and gets a Rolo of their own.
//
// This is the one part of the service a stranger can reach, so it can do
// almost nothing: it shows a form, checks the *shape* of what was typed,
// and leaves a small request file in a folder. It cannot create anything,
// does not know which invitation codes exist, and never sees a person's
// data. A separate worker on the server (`fleet.sh worker`) reads the
// request, checks the invitation, creates the copy, and leaves an answer
// this page shows. Plain Node, no dependencies, no build step.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Kept in step with `valid_name` in fleet.sh, which has the last word. */
const RESERVED = new Set(["www", "admin", "api", "app", "mail", "connect", "rolo", "fleet", "proxy", "status", "help", "support", "join", "signup"]);
const NAME = /^[a-z][a-z0-9-]{1,30}$/;
/** The alphabet `random_code` in fleet.sh draws from: no 0/O, 1/l/i. */
const CODE = /^[a-hjkmnp-z2-9]{12}$/;
const ID = /^[a-f0-9]{32}$/;
const MAX_BODY = 2048;

export function validName(name) {
  return NAME.test(name) && !name.includes("--") && !RESERVED.has(name);
}

/** What people type: capitals, spaces and dashes in a code are theirs, not part of it. */
export function tidyCode(raw) {
  return String(raw ?? "").toLowerCase().replace(/[\s-]/g, "");
}

export function tidyName(raw) {
  return String(raw ?? "").trim().toLowerCase();
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function page(title, body, { refresh = 0 } = {}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ""}
<title>${esc(title)}</title>
<style>
  :root { --bg:#fafafa; --card:#fff; --fg:#18181b; --muted:#6b7280; --line:#e4e4e7; --brand:#4f39f6; --bad:#b91c1c; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0f0f11; --card:#18181b; --fg:#f4f4f5; --muted:#a1a1aa; --line:#2e2e33; --brand:#7c6cff; --bad:#f87171; } }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; padding:24px 16px; background:var(--bg); color:var(--fg);
         font:15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width:100%; max-width:420px; background:var(--card); border:1px solid var(--line); border-radius:12px; padding:28px; }
  .brand { font-weight:600; font-size:14px; margin-bottom:20px; }
  h1 { font-size:20px; line-height:1.3; margin:0 0 6px; }
  p { margin:0 0 14px; color:var(--muted); font-size:14px; }
  label { display:block; font-size:13px; font-weight:500; margin:14px 0 6px; }
  input { width:100%; height:38px; padding:0 10px; border:1px solid var(--line); border-radius:8px; background:transparent; color:inherit; font:inherit; }
  input:focus { outline:2px solid var(--brand); outline-offset:1px; }
  .address { display:flex; align-items:center; gap:6px; }
  .address input { flex:1; min-width:0; }
  .address span { color:var(--muted); font-size:13px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .hint { font-size:12px; margin:6px 0 0; }
  .error { color:var(--bad); font-size:13px; margin:14px 0 0; }
  button, .button { display:flex; align-items:center; justify-content:center; width:100%; margin-top:20px; height:40px; border:0; border-radius:8px;
          background:var(--brand); color:#fff; font:inherit; font-weight:600; text-decoration:none; cursor:pointer; }
  .box { border:1px solid var(--line); border-radius:8px; padding:10px 12px; margin:0 0 12px; font-size:14px; overflow-wrap:anywhere; }
  .box b { display:block; font-size:12px; font-weight:500; color:var(--muted); margin-bottom:2px; }
  code { font:14px ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing:.04em; }
  a { color:var(--brand); }
  .small { font-size:12px; margin-top:16px; }
</style>
</head>
<body><main><div class="brand">Rolo</div>${body}</main></body>
</html>`;
}

function formPage(domain, { error = "", code = "", name = "" } = {}) {
  return page(
    "Get your own Rolo",
    `<h1>Get a Rolo of your own</h1>
<p>Rolo keeps you in touch with the people who matter: it remembers when you last spoke and tells you when it has been too long. Yours is private — a separate copy that only you can open.</p>
<form method="post" action="/join" autocomplete="off">
  <label for="code">Invitation code</label>
  <input id="code" name="code" required maxlength="40" value="${esc(code)}" autocapitalize="none" spellcheck="false" autofocus>
  <p class="hint">The code you were sent by the person who invited you.</p>
  <label for="name">Choose your address</label>
  <div class="address"><input id="name" name="name" required maxlength="31" value="${esc(name)}" autocapitalize="none" spellcheck="false" placeholder="yourname"><span>.${esc(domain)}</span></div>
  <p class="hint">Small letters, numbers and hyphens, starting with a letter. This is where you will sign in; it cannot be changed later.</p>
  ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ""}
  <button type="submit">Create my Rolo</button>
</form>`
  );
}

const REFUSALS = {
  invite: "That invitation code is not one we know, or it has already been used. Check it with the person who invited you.",
  taken: "That address is already someone's. Go back and choose another — your invitation code has not been used up.",
  name: "That address cannot be used. Go back and choose another — your invitation code has not been used up.",
  full: "Every place in this early version of Rolo is taken for now. Your invitation code has not been used up; ask the person who invited you.",
  failed: "Something went wrong while setting up your Rolo. Nothing of yours was lost and your invitation code has not been used up. Please tell the person who invited you.",
};

function readResult(queueDir, id) {
  let text;
  try {
    text = fs.readFileSync(path.join(queueDir, "results", id), "utf8");
  } catch {
    return null;
  }
  const out = {};
  for (const line of text.split("\n")) {
    const eq = line.indexOf("=");
    if (eq > 0) out[line.slice(0, eq)] = line.slice(eq + 1).trim();
  }
  return out.status ? out : null;
}

/**
 * The server. `queueDir` holds `requests/` (written here, read by the
 * worker) and `results/` (written by the worker, read here).
 */
export function createSignupServer({ queueDir, domain, scheme = "https", now = () => Date.now(), limits = {} }) {
  const perVisitor = limits.perVisitor ?? 8; // tries per visitor per window
  const perVisitorWindowMs = limits.perVisitorWindowMs ?? 10 * 60_000;
  const overall = limits.overall ?? 60; // tries per hour, everyone together
  const maxWaiting = limits.maxWaiting ?? 20; // requests the worker has not got to yet
  const giveUpAfterMs = limits.giveUpAfterMs ?? 4 * 60_000;

  const tries = new Map(); // visitor → times of recent tries
  let allTries = [];
  const waiting = new Map(); // request id → when it was made

  const visitorOf = (req) => {
    // Behind the web server in front, the last address it appended is the visitor's.
    const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return forwarded.at(-1) ?? req.socket.remoteAddress ?? "unknown";
  };

  const tooMany = (visitor) => {
    const t = now();
    allTries = allTries.filter((at) => t - at < 60 * 60_000);
    const mine = (tries.get(visitor) ?? []).filter((at) => t - at < perVisitorWindowMs);
    if (mine.length >= perVisitor || allTries.length >= overall) {
      tries.set(visitor, mine);
      return true;
    }
    mine.push(t);
    tries.set(visitor, mine);
    allTries.push(t);
    // The map must not grow without end.
    if (tries.size > 5000) for (const [k, v] of tries) if (v.every((at) => t - at >= perVisitorWindowMs)) tries.delete(k);
    return false;
  };

  const send = (res, status, html, extra = {}) => {
    res.writeHead(status, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
      // No scripts at all; the form may only post back here.
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      ...extra,
    });
    res.end(html);
  };

  const readBody = (req) =>
    new Promise((resolve) => {
      let size = 0;
      const chunks = [];
      req.on("data", (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          // Stop listening; the caller answers and then hangs up.
          req.pause();
          resolve(null);
        } else chunks.push(c);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", () => resolve(null));
    });

  async function join(req, res) {
    if (!String(req.headers["content-type"] ?? "").startsWith("application/x-www-form-urlencoded")) {
      return send(res, 415, formPage(domain, { error: "That did not come from this form. Please try again." }));
    }
    const body = await readBody(req);
    if (body === null) {
      res.on("finish", () => req.destroy());
      return send(res, 413, formPage(domain, { error: "That was too long. Please try again." }), { connection: "close" });
    }
    const fields = new URLSearchParams(body);
    const code = tidyCode(fields.get("code"));
    const name = tidyName(fields.get("name"));
    const again = (error, status = 400) => send(res, status, formPage(domain, { error, code: fields.get("code") ?? "", name }));

    if (!CODE.test(code)) return again("An invitation code is twelve letters and numbers. Check it against the one you were sent.");
    if (!validName(name)) {
      return again(
        RESERVED.has(name)
          ? "That address is kept back. Please choose another."
          : "An address is 2 to 31 small letters, numbers or hyphens, and starts with a letter — for example “ana” or “ben-hart”."
      );
    }
    // Counted only now: a slip of the fingers tells nobody anything and
    // costs nothing. A well-formed try is a guess at a code, and those
    // are rationed.
    if (tooMany(visitorOf(req))) return again("Too many tries from here just now. Wait ten minutes and try again.", 429);
    let queued;
    try {
      queued = fs.readdirSync(path.join(queueDir, "requests")).filter((f) => ID.test(f)).length;
    } catch {
      queued = Infinity;
    }
    if (queued >= maxWaiting) return again("A lot of people are signing up right now. Please try again in a few minutes.", 503);

    const id = randomBytes(16).toString("hex");
    try {
      // Written whole, then given its name: the worker never reads half a request.
      const tmp = path.join(queueDir, "requests", `.new-${id}`);
      fs.writeFileSync(tmp, `${code}\n${name}\n`, { mode: 0o600 });
      fs.renameSync(tmp, path.join(queueDir, "requests", id));
    } catch {
      return again("Sign-up is not available right now. Please try again later.", 503);
    }
    waiting.set(id, now());
    res.writeHead(303, { location: `/wait/${id}`, "cache-control": "no-store" });
    res.end();
  }

  function wait(res, id) {
    const result = readResult(queueDir, id);
    if (result?.status === "ready" && validName(result.name ?? "") && CODE.test(result.code ?? "")) {
      waiting.delete(id);
      const address = `${scheme}://${result.name}.${domain}`;
      return send(
        res,
        200,
        page(
          "Your Rolo is ready",
          `<h1>Your Rolo is ready</h1>
<p>One step left: choose the password that protects it.</p>
<div class="box"><b>Your address — bookmark it, this is where you sign in</b>${esc(address)}</div>
<div class="box"><b>Your setup code — needed once, on the next screen</b><code>${esc(result.code)}</code></div>
<a class="button" href="${esc(`${address}/setup?code=${result.code}`)}">Open my Rolo</a>
<p class="small">If the next page does not load at first, wait a minute and try the address again: a brand-new address can take a moment to work.</p>`
        )
      );
    }
    if (result?.status === "refused") {
      waiting.delete(id);
      return send(
        res,
        200,
        page("Not this time", `<h1>That did not work</h1><p>${esc(REFUSALS[result.reason] ?? REFUSALS.failed)}</p><a class="button" href="/">Go back</a>`)
      );
    }
    const since = waiting.get(id);
    if (since === undefined) {
      return send(res, 404, page("Link expired", `<h1>This page has expired</h1><p>If you were setting up a Rolo, start again — an invitation code is only used up once your Rolo exists.</p><a class="button" href="/">Start again</a>`));
    }
    if (now() - since > giveUpAfterMs) {
      return send(
        res,
        200,
        page("Taking too long", `<h1>This is taking longer than it should</h1><p>Your Rolo may still appear, but something is probably stuck. Please tell the person who invited you; your invitation code is not lost.</p><a class="button" href="/wait/${id}">Check again</a>`)
      );
    }
    return send(
      res,
      200,
      page("Setting up your Rolo", `<h1>Setting up your Rolo…</h1><p>This usually takes under a minute. The page updates by itself — there is nothing to press.</p>`, { refresh: 3 })
    );
  }

  return http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/") return send(res, 200, formPage(domain));
    if (req.method === "POST" && url.pathname === "/join") return void join(req, res);
    if (req.method === "GET" && url.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
      return res.end("ok");
    }
    const waitFor = /^\/wait\/([a-f0-9]{32})$/.exec(url.pathname);
    if (req.method === "GET" && waitFor) return wait(res, waitFor[1]);
    return send(res, 404, page("Not found", `<h1>Nothing here</h1><p>This address is only for getting a Rolo with an invitation.</p><a class="button" href="/">Go to the start</a>`));
  });
}

// Run as a program (not imported by a test).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const domain = process.env.SIGNUP_DOMAIN;
  const queueDir = process.env.SIGNUP_QUEUE ?? "/queue";
  if (!domain) {
    console.error("signup: SIGNUP_DOMAIN is not set.");
    process.exit(1);
  }
  const port = Number(process.env.SIGNUP_PORT ?? 3090);
  createSignupServer({ queueDir, domain, scheme: process.env.SIGNUP_SCHEME ?? "https" }).listen(port, "0.0.0.0", () => {
    console.log(`signup: listening on ${port} for ${domain}`);
  });
}

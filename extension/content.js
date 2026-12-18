// Runs inside a linkedin.com tab, in your own logged-in Chrome.
//
// This is the whole reason the extension exists. A server-side scraper is
// blocked by Cloudflare's bot management before it sends a header — the
// TLS handshake alone gives it away. Here there is nothing to fake: the
// request IS Chrome's, from a real linkedin.com page, with the session
// cookies the browser already manages and the bot-check the browser
// already passed. Same API, same pacing, no impersonation anywhere.

const ENDPOINT =
  "https://www.linkedin.com/voyager/api/relationships/dash/connections";
const DECORATION =
  "com.linkedin.voyager.dash.deco.web.mynetwork.ConnectionListWithProfile-16";
const PAGE_SIZE = 40; // LinkedIn's own page size
const PAGE_DELAY_MS = 2500; // deliberately slow — see SPEC §9b pacing
const MAX_PAGES = 250; // safety net against a paging bug

// ---------- run state ----------
//
// One record in chrome.storage.local, `run`, is the whole UI contract: the
// popup renders from it (so reopening mid-sync shows live progress, not a
// blank), and the service worker paints the badge from it. Written here
// because this is where the truth is.

let active = null; // "sync" | "enrich" while a run is going, else null
let stopRequested = false;

async function setRun(patch) {
  const { run } = await chrome.storage.local.get("run");
  await chrome.storage.local.set({
    run: { ...(run ?? {}), ...patch, updatedAt: Date.now() },
  });
}

async function beginRun(kind) {
  if (active) throw new Error(`A ${active} run is already going in this tab.`);
  active = kind;
  stopRequested = false;
  await setRun({ kind, status: "running", startedAt: Date.now(), progress: {}, result: null, error: null });
}

async function endRun(patch) {
  active = null;
  await setRun(patch);
}

class Stopped extends Error {}
/** LinkedIn said no. The run ends; nobody is marked as checked on the strength of it. */
class Refused extends Error {}

/** This many profiles in a row with no answer at all means the endpoint moved, not that the people did. */
const UNREACHABLE_LIMIT = 3;

/** Sleep that wakes early on Stop, so the button feels immediate instead
 * of waiting out a 4 s profile delay. */
async function sleep(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (stopRequested) throw new Stopped();
    await new Promise((r) => setTimeout(r, Math.min(250, until - Date.now())));
  }
}

/** JSESSIONID doubles as the CSRF token; it is not HttpOnly, by design. */
function csrfToken() {
  const match = document.cookie.match(/JSESSIONID="?([^;"]+)"?/);
  return match ? match[1] : null;
}

function pageUrl(start) {
  const params = new URLSearchParams({
    decorationId: DECORATION,
    count: String(PAGE_SIZE),
    q: "search",
    sortType: "RECENTLY_ADDED",
    start: String(start),
  });
  return `${ENDPOINT}?${params.toString()}`;
}

async function runSync(report) {
  const csrf = csrfToken();
  if (!csrf) {
    throw new Error(
      "No JSESSIONID cookie on this page — are you logged in to LinkedIn?"
    );
  }

  const sessionId = crypto.randomUUID();
  let total = null;
  let seen = 0;
  // A page that adds nobody new usually means `start` isn't advancing the
  // window and LinkedIn is re-serving the first page. One such page could
  // be a coincidence at the tail; two in a row is a paging failure worth
  // naming, not a silent early stop that looks like success.
  let noNewStreak = 0;
  let stopReason = `hit the ${MAX_PAGES}-page cap`;
  // Set when the run ended for a reason other than "that was everyone":
  // the result then carries a warning instead of looking like a clean run.
  let cutShort = true;

  for (let page = 0; page < MAX_PAGES; page++) {
    if (stopRequested) {
      stopReason = "stopped by you";
      cutShort = false;
      break;
    }
    const res = await fetch(pageUrl(page * PAGE_SIZE), {
      method: "GET",
      credentials: "include", // same-origin: the browser attaches everything
      headers: {
        accept: "application/vnd.linkedin.normalized+json+2.1",
        "csrf-token": csrf,
        "x-restli-protocol-version": "2.0.0",
      },
    });
    if (res.status === 429) {
      throw new Error("LinkedIn rate-limited the request. Try again later.");
    }
    if (!res.ok) {
      throw new Error(`LinkedIn returned HTTP ${res.status} on page ${page + 1}.`);
    }
    const payload = await res.json();

    // Hand the raw page to Rolo; the parsing lives there, with its tests.
    const ack = await chrome.runtime.sendMessage({
      type: "page",
      sessionId,
      payload,
    });
    if (!ack?.ok) throw new Error(ack?.error ?? "Rolo rejected the page.");

    const before = seen;
    seen = ack.received ?? seen;
    if (typeof ack.total === "number") total = ack.total;

    report({ page: page + 1, seen, total });
    await setRun({ progress: { page: page + 1, seen, total } });

    const elements = Array.isArray(payload?.elements) ? payload.elements.length : 0;
    if (elements === 0 && (ack.parsed ?? 0) === 0) {
      stopReason = `page ${page + 1} came back empty`;
      // An empty page is the end of the list only when the list is
      // complete, or LinkedIn gave no total to check against.
      cutShort = total !== null && seen < total;
      break;
    }
    if (seen === before) {
      noNewStreak += 1;
      if (noNewStreak >= 2) {
        stopReason =
          `pages ${page} and ${page + 1} added nobody new — LinkedIn is re-serving the same window, so 'start' is not paging`;
        break;
      }
    } else {
      noNewStreak = 0;
    }
    if (total !== null && seen >= total) {
      stopReason = `reached the reported total of ${total}`;
      cutShort = false;
      break;
    }

    try {
      await sleep(PAGE_DELAY_MS);
    } catch (err) {
      if (!(err instanceof Stopped)) throw err;
      stopReason = "stopped by you";
      cutShort = false;
      break;
    }
  }

  // Stopping early still imports what was fetched: imports only ever add
  // or update, so a partial list is a smaller list, never a wrong one.
  // (An empty first page still goes to Rolo, which fails it loudly as a
  // shape change — that message is the useful one.)
  if (seen === 0 && stopReason === "stopped by you") {
    throw new Error("Stopped before the first page landed — nothing imported.");
  }
  const done = await chrome.runtime.sendMessage({
    type: "done",
    sessionId,
    stopReason,
  });
  if (!done?.ok) throw new Error(done?.error ?? "Rolo rejected the import.");
  // What was read is imported either way (imports only add or update) —
  // but a run that did not reach everyone must not read as "Done".
  const warning = cutShort
    ? `This run did not reach everyone: it read ${seen}${total !== null ? ` of about ${total}` : ""} connections, then ${stopReason}. ` +
      "What it read was imported. Run it again later; if it stops at the same place, LinkedIn has changed something and the extension needs an update."
    : null;
  return { ...done.result, stopReason, stopped: stopReason === "stopped by you", warning };
}

// ---------- profile enrichment (SPEC §9d) ----------
//
// The connections endpoint carries no geography at all — verified against
// a live payload, every key at every depth — and nothing about what a
// person works on beyond a headline. Both exist only on the individual
// profile, so they cost one request per person. That cost is the entire
// design: this runs slowly, a capped number of profiles a day, in
// priority order, so the traffic looks like someone reading LinkedIn
// rather than a crawler emptying it.
//
// Since 0.5.0 one request reads the whole profile — place, roles with
// what the person wrote under each, schools, About — and the raw answer
// goes to Rolo, which does the reading. Which request returns a whole
// profile is Rolo's to say (it sends the list with each batch), so when
// LinkedIn retires one the fix is on the server. This script only ever
// asks linkedin.com, for a path under /voyager/api/.

const PROFILE_DELAY_MS = 4000; // slower than the list sync: more requests
const ENRICH_BATCH = 10;

// The top of a profile — a name, a headline, a place. What 0.4 asked for,
// and still the fallback when no whole-profile request works. LinkedIn
// has moved this endpoint before and will again, so try the known forms
// and remember whichever answers.
const PROFILE_ENDPOINTS = [
  (id) =>
    `/voyager/api/identity/dash/profiles?q=memberIdentity&memberIdentity=${encodeURIComponent(id)}&decorationId=com.linkedin.voyager.dash.deco.identity.profile.WebTopCardCore-6`,
  (id) => `/voyager/api/identity/profiles/${encodeURIComponent(id)}/profileView`,
  (id) =>
    `/voyager/api/identity/dash/profiles?q=memberIdentity&memberIdentity=${encodeURIComponent(id)}`,
];
let workingEndpoint = null;

/** One GET to LinkedIn's own API from its own page. Rate limiting always ends the run. */
async function voyagerGet(path, csrf) {
  const res = await fetch(path, {
    credentials: "include",
    headers: {
      accept: "application/vnd.linkedin.normalized+json+2.1",
      "csrf-token": csrf,
      "x-restli-protocol-version": "2.0.0",
    },
  });
  // Rate limiting is never something to route around — stop the whole run.
  if (res.status === 429) {
    throw new Error("LinkedIn rate-limited the request. Try again later.");
  }
  // Neither is a refusal: signed out (401), not allowed (403), LinkedIn's
  // own "we think you are a robot" (999), or being sent to the sign-in
  // page. Asking the next profile would be pushing against a closed door.
  // …or anywhere else that is not the API that was asked.
  const elsewhere = res.redirected && !new URL(res.url, location.origin).pathname.startsWith("/voyager/");
  const refused =
    res.status === 401 || res.status === 403 || res.status === 999 || (res.redirected && /\/(login|authwall|checkpoint)/.test(res.url)) || elsewhere;
  if (refused || !res.ok) return { ok: false, refused, status: res.status, payload: null };
  const payload = await res.json().catch(() => null);
  return { ok: payload !== null && typeof payload === "object", refused: false, status: res.status, payload };
}

function refusal(status) {
  return new Refused(
    `LinkedIn refused the request (HTTP ${status}). The run has stopped and nothing more was asked. ` +
      "Check that you are still signed in to LinkedIn, then try again another day."
  );
}

async function fetchProfile(id, csrf) {
  const candidates = workingEndpoint ? [workingEndpoint] : PROFILE_ENDPOINTS;
  let lastStatus = null;
  let first = true;
  for (const build of candidates) {
    // Never two requests to LinkedIn without the pause between them.
    if (!first) await sleep(PROFILE_DELAY_MS);
    first = false;
    const res = await voyagerGet(build(id), csrf);
    if (res.refused) throw refusal(res.status);
    lastStatus = res.status;
    if (!res.ok) continue;
    workingEndpoint = build;
    return res.payload;
  }
  // A single 404 is just a profile that moved or a member who left; only a
  // total failure across every candidate is worth reporting upward.
  return { __unreachable: lastStatus };
}

// ---------- whole profiles ----------

/** How many answers in a row may lack career sections before the run says LinkedIn changed. */
const CARD_LIMIT = 5;
/** How many people to try every known request on before concluding none returns a whole profile. */
const PROBE_PEOPLE = 3;
/** After that conclusion, how long before trying again unprompted. A new list from Rolo tries at once. */
const PROBE_AGAIN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * What is remembered between runs about the whole-profile requests, each
 * against the list Rolo sent at the time (its keys, joined): `working`
 * is the request that returned career sections; `refusedFor` is the list
 * during which LinkedIn refused a request that had never worked;
 * `noneAt`/`noneFor` is when every request in a list was found not to
 * return a whole profile.
 */
async function requestMemory() {
  const { profileRequests } = await chrome.storage.local.get("profileRequests");
  return { working: null, refusedFor: null, noneAt: null, noneFor: null, ...(profileRequests ?? {}) };
}

async function rememberRequests(memory) {
  await chrome.storage.local.set({ profileRequests: memory });
}

/** Rolo's list, kept only to what this script will ask: a path under /voyager/api/ with a place for the id. */
function usableRequests(list) {
  return (Array.isArray(list) ? list : []).filter(
    (r) =>
      r &&
      typeof r.key === "string" &&
      typeof r.path === "string" &&
      r.path.startsWith("/voyager/api/") &&
      !r.path.includes("..") &&
      r.path.includes("{id}")
  );
}

/**
 * Ask for one person's whole profile and hand the answer to Rolo.
 *  - { kind: "full", ack }      Rolo read a profile with its career sections.
 *  - { kind: "card", ack }      LinkedIn answered with only the top of the profile.
 *  - { kind: "unanswered" }     no request got an answer for this person.
 * Throws Refused when LinkedIn declines, Stopped on Stop.
 */
async function readWhole(id, csrf, requests, memory, statuses) {
  const proven = requests.find((r) => r.key === memory.working) ?? null;
  const order = proven ? [proven] : requests;
  let card = null;
  let lastStatus = null;
  let first = true;
  for (const req of order) {
    if (!first) await sleep(PROFILE_DELAY_MS);
    first = false;
    const res = await voyagerGet(req.path.split("{id}").join(encodeURIComponent(id)), csrf);
    if (res.refused) {
      // A refusal ends the run, and no other request is tried because of
      // it — not now, and not on a later run: when the request had never
      // worked, career reading stays off until Rolo's list changes (which
      // takes a person). One that had worked means the session was
      // declined, not the request.
      if (!proven) {
        memory.refusedFor = requests.map((r) => r.key).join(",");
        await rememberRequests(memory);
      }
      throw refusal(res.status);
    }
    lastStatus = res.status;
    statuses.set(req.key, res.ok ? "answered without career sections" : `HTTP ${res.status}`);
    if (!res.ok) continue;
    const ack = await chrome.runtime.sendMessage({ type: "enrichProfile", publicIdentifier: id, payload: res.payload });
    if (!ack?.ok) throw new Error(ack?.error ?? "Rolo rejected the profile.");
    if (ack.shape === "full") {
      statuses.set(req.key, "whole profile");
      if (memory.working !== req.key) {
        memory.working = req.key;
        memory.noneAt = null;
        memory.noneFor = null;
        await rememberRequests(memory);
      }
      return { kind: "full", ack, payload: res.payload };
    }
    card = { ack, payload: res.payload };
  }
  if (card) return { kind: "card", ack: card.ack, payload: card.payload };
  return { kind: "unanswered", status: lastStatus };
}

async function runEnrich(report) {
  const csrf = csrfToken();
  if (!csrf) {
    throw new Error(
      "No JSESSIONID cookie on this page — are you logged in to LinkedIn?"
    );
  }

  let located = 0;
  let attempted = 0;
  let warning = null;
  // Whole profiles read, how many of them changed something in Rolo, and
  // how many roles they carried between them.
  let whole = 0;
  let gained = 0;
  let roles = 0;

  const memory = await requestMemory();
  // "career": one request for the whole profile. "places": the top card
  // only, as before 0.5 — used when Rolo is older, or no request works.
  let mode = "career";
  const statuses = new Map();
  // People for whom every request answered without career sections.
  let probed = 0;
  // Under a request that has worked: answers without career sections,
  // held until a whole profile proves the request still works.
  let cards = [];

  // Everything the extension has learned but not yet handed back. Flushed
  // after each batch, and on Stop — a checked profile must be stamped
  // even when the run ends early, or the queue re-offers it tomorrow.
  let pending = [];
  // Profiles that gave no answer, held back until it is clear whether
  // that was about them or about LinkedIn (see UNREACHABLE_LIMIT).
  let unanswered = [];
  // Profiles to mark as looked at with nothing found (a member who left,
  // a profile that shows this account only its top).
  let missing = [];
  const flush = async () => {
    if (missing.length > 0) {
      const ack = await chrome.runtime.sendMessage({ type: "enrichMissing", identifiers: missing });
      missing = [];
      if (!ack?.ok) throw new Error(ack?.error ?? "Rolo rejected the results.");
    }
    if (pending.length === 0) return;
    const ack = await chrome.runtime.sendMessage({ type: "enrichResult", results: pending });
    pending = [];
    if (!ack?.ok) throw new Error(ack?.error ?? "Rolo rejected the results.");
    located += ack.summary?.located ?? 0;
    if (ack.warning) warning = ack.warning;
  };
  const markChecked = (list) => {
    if (mode === "career") missing.push(...list.map((u) => u.publicIdentifier));
    else pending.push(...list);
  };

  // Asked in this run and got no answer. Rolo offers them again (they are
  // not marked as checked yet), so they are skipped rather than asked twice.
  const tried = new Set();
  let answered = 0;
  // The run is ending normally with a few unanswered profiles in hand. If
  // LinkedIn answered for anyone at all, those were one-offs — a member
  // who left — and are marked as checked. If it answered for nobody, the
  // run proved nothing about them.
  const settle = () => {
    // People held because their answer carried nothing are left as they
    // are: only a whole profile read after them shows it was about them.
    cards = [];
    if (unanswered.length === 0) return;
    if (answered > 0) markChecked(unanswered);
    else {
      warning =
        warning ??
        `LinkedIn gave no answer for ${unanswered.length === 1 ? "the one profile" : `any of the ${unanswered.length} profiles`} asked. Nobody was marked as checked.`;
    }
    unanswered = [];
  };
  const finish = (extra) => {
    // Ten whole profiles and not one role between them is a reader that
    // stopped matching, not ten people without a career.
    if (!warning && whole >= 10 && roles === 0) {
      warning =
        `None of the ${whole} profiles read carried any experience. That is more likely a change in LinkedIn's response than a coincidence — Rolo's reader needs an update.`;
    }
    return { attempted, located, whole, gained, roles, mode, warning, ...extra };
  };

  for (;;) {
    if (stopRequested) {
      settle();
      await flush();
      return finish({ stopReason: "stopped by you", stopped: true });
    }
    const batch = await chrome.runtime.sendMessage({
      type: "enrichNext",
      batchSize: ENRICH_BATCH,
      career: mode === "career",
    });
    if (!batch?.ok) throw new Error(batch?.error ?? "Rolo wouldn't hand out work.");
    const requests = usableRequests(batch.requests);
    if (mode === "career") {
      const listKey = requests.map((r) => r.key).join(",");
      if (!batch.career || requests.length === 0) {
        // A Rolo from before whole profiles: places only, as it expects.
        mode = "places";
        continue;
      }
      if (memory.working && !requests.some((r) => r.key === memory.working)) memory.working = null;
      if (memory.refusedFor === listKey) {
        // LinkedIn refused a request from this very list on an earlier
        // run. None of the list is sent again until Rolo changes it.
        warning =
          warning ??
          "Career history is not being read: LinkedIn refused a request Rolo named, and no other is tried on the strength of a refusal. Places are still filled in. It is tried again when Rolo's list of requests changes.";
        mode = "places";
        continue;
      }
      if (!memory.working && memory.noneFor === listKey && memory.noneAt && Date.now() - memory.noneAt < PROBE_AGAIN_MS) {
        // Every request in this list was tried recently and none returned
        // a whole profile. Not asked again until the list changes.
        warning =
          warning ??
          "Career history is not being read: none of the requests Rolo knows returns it from LinkedIn at the moment. Places are still filled in. Rolo needs an update — nothing is wrong on your side.";
        mode = "places";
        continue;
      }
    }
    const offered = batch.profiles ?? [];
    const profiles = offered.filter((p) => !tried.has(p.publicIdentifier));
    const queued = batch.queued ?? 0;
    const remainingToday = batch.remainingToday ?? 0;
    // Empty means either the queue is drained or today's budget is spent
    // (or all that is left is what already went unanswered in this run).
    // All are a clean stop, not a failure.
    if (profiles.length === 0) {
      settle();
      await flush();
      return finish({
        queued,
        stopReason:
          offered.length === 0 && queued > 0
            ? "today's budget is spent — it picks up again tomorrow"
            : "every contact has been checked",
      });
    }
    // How far this run can go: what's queued, bounded by today's budget
    // (which already excludes this batch, hence adding it back).
    const ceiling = attempted + Math.min(queued, remainingToday + profiles.length);

    for (const p of profiles) {
      if (stopRequested) break;
      let outcome;
      try {
        if (mode === "career") {
          outcome = await readWhole(p.publicIdentifier, csrf, requests, memory, statuses);
        } else {
          const payload = await fetchProfile(p.publicIdentifier, csrf);
          outcome = payload?.__unreachable ? { kind: "unanswered", status: payload.__unreachable } : { kind: "place", payload };
        }
      } catch (err) {
        if (err instanceof Stopped) break;
        // In places mode the request is the one that has always worked,
        // so a refusal there is about the session — and so, most likely,
        // was the earlier one that switched career reading off.
        if (err instanceof Refused && mode === "places" && memory.refusedFor) {
          memory.refusedFor = null;
          await rememberRequests(memory);
        }
        // Hand back what was really learned before stopping. Nobody still
        // held — unanswered, or answered with nothing — is marked as
        // checked on the strength of a run that ended like this.
        await flush().catch(() => {});
        throw err;
      }
      tried.add(p.publicIdentifier);

      // While no request is proven, an answer with no career sections and
      // no answer at all say the same thing about this person: none of
      // the requests Rolo names returned their profile.
      const probing = mode === "career" && !memory.working;
      if (probing && (outcome.kind === "card" || outcome.kind === "unanswered")) {
        if (outcome.kind === "card") answered += 1;
        probed += 1;
        attempted += 1;
        if (probed >= PROBE_PEOPLE) {
          const detail = [...statuses.entries()].map(([k, v]) => `${k}: ${v}`).join("; ");
          await chrome.runtime.sendMessage({ type: "enrichUnreadable", payload: outcome.payload ?? {}, detail }).catch(() => {});
          memory.noneAt = Date.now();
          memory.noneFor = requests.map((r) => r.key).join(",");
          await rememberRequests(memory);
          warning =
            `Career history could not be read: none of the requests Rolo knows returned it from LinkedIn (${detail}). ` +
            "Places are still filled in. Rolo has kept what the answers looked like; it needs an update — nothing is wrong on your side.";
          mode = "places";
        }
        const progress = { attempted, located, whole, gained, queued, ceiling };
        report(progress);
        await setRun({ progress });
        try {
          await sleep(PROFILE_DELAY_MS);
        } catch (err) {
          if (!(err instanceof Stopped)) throw err;
          break;
        }
        if (mode === "places") break;
        continue;
      }

      if (outcome.kind === "unanswered") {
        // One profile that does not answer is a member who left. Several
        // in a row is LinkedIn no longer answering this request at all:
        // stop, and do not mark any of them as checked — that would put
        // them out of reach for months on the strength of an error.
        unanswered.push({ publicIdentifier: p.publicIdentifier, location: null });
        if (unanswered.length >= UNREACHABLE_LIMIT) {
          if (mode === "career" && memory.working) {
            // The request that used to work no longer answers: look again next time.
            memory.working = null;
            await rememberRequests(memory);
          }
          await flush().catch(() => {});
          throw new Refused(
            `LinkedIn did not answer ${unanswered.length} profile requests in a row (HTTP ${outcome.status}). ` +
              "The run has stopped. Those contacts were not marked as checked. If this keeps happening, LinkedIn has changed something and the extension needs an update."
          );
        }
      } else if (outcome.kind === "place") {
        // An answer proves the ones before it were one-offs.
        answered += 1;
        markChecked(unanswered);
        unanswered = [];
        pending.push({ publicIdentifier: p.publicIdentifier, location: extractLocationFrom(outcome.payload) });
      } else if (outcome.kind === "full" && !outcome.ack.empty) {
        answered += 1;
        markChecked(unanswered);
        unanswered = [];
        // …and that the answers with nothing in them were about those people.
        missing.push(...cards);
        cards = [];
        whole += 1;
        if (outcome.ack.gained) gained += 1;
        roles += outcome.ack.read?.roles ?? 0;
        if (outcome.ack.read?.location) located += 1;
      } else {
        // An answer with nothing to read in it, from a request that has
        // returned whole profiles: only the top of the profile, or the
        // sections with nothing in them. That is this person's profile —
        // or LinkedIn has changed the answer for everyone. Held until the
        // next profile that does carry something; Rolo asks again in a week.
        answered += 1;
        cards.push(p.publicIdentifier);
        if (cards.length >= CARD_LIMIT) {
          memory.working = null;
          await rememberRequests(memory);
          await chrome.runtime
            .sendMessage({ type: "enrichUnreadable", payload: outcome.payload ?? {}, detail: `${CARD_LIMIT} answers in a row carried nothing to read.` })
            .catch(() => {});
          cards = [];
          await flush().catch(() => {});
          throw new Refused(
            `The last ${CARD_LIMIT} profiles came back with nothing to read in them. The run has stopped and those contacts were not marked as read. ` +
              "LinkedIn has probably changed its answer; Rolo has kept what the answer looked like so it can be fixed."
          );
        }
      }
      attempted += 1;
      const progress = { attempted, located, whole, gained, queued, ceiling };
      report(progress);
      await setRun({ progress });
      try {
        await sleep(PROFILE_DELAY_MS);
      } catch (err) {
        if (!(err instanceof Stopped)) throw err;
        break;
      }
    }

    await flush();
    const progress = { attempted, located, whole, gained, queued, ceiling };
    report(progress);
    await setRun({ progress });
  }
}

// Structural, like the connections parser: look for keys that mean a place
// anywhere in the response rather than walking a fixed path a rename would
// break. Kept in sync with LOCATION_KEYS in src/lib/linkedin/enrich.ts.
const LOCATION_KEYS = [
  "geoLocationName",
  "locationName",
  "defaultLocalizedName",
  "geoRegionName",
  "displayName",
  "location",
  "geoLocation",
  "geoRegion",
  "country",
  "countryName",
];

function extractLocationFrom(payload) {
  const found = new Map();
  const usable = (v) =>
    typeof v === "string" &&
    v.trim().length >= 2 &&
    v.trim().length <= 120 &&
    !/^urn:/i.test(v.trim()) &&
    !/^[0-9]+$/.test(v.trim());
  const walk = (v, d) => {
    if (d > 10 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, d + 1));
    for (const key of LOCATION_KEYS) {
      if (!found.has(key) && usable(v[key])) found.set(key, v[key].trim());
    }
    Object.values(v).forEach((x) => walk(x, d + 1));
  };
  walk(payload, 0);
  for (const key of LOCATION_KEYS) {
    if (found.has(key)) return found.get(key);
  }
  return null;
}

// ---------- reading the page the owner is on (SPEC §9c capture) ----------
//
// Nothing here makes a request. A profile page already carries what Rolo
// needs — LinkedIn embeds its own API responses in <code> blocks for the
// SPA to hydrate from, and the visible heading is a fallback when it
// navigated client-side and those blocks are stale.

function profileIdFromLocation() {
  const m = location.pathname.match(/^\/in\/([^/]+)\/?/);
  return m ? decodeURIComponent(m[1]).toLowerCase() : null;
}

/** Find the profile record for `id` in an embedded API blob: an object
 * whose publicIdentifier matches, with at least a name part. */
function findProfileRecord(value, id, depth = 0) {
  if (depth > 12 || !value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const v of value) {
      const hit = findProfileRecord(v, id, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (
    typeof value.publicIdentifier === "string" &&
    value.publicIdentifier.toLowerCase() === id &&
    (typeof value.firstName === "string" || typeof value.lastName === "string")
  ) {
    return value;
  }
  for (const v of Object.values(value)) {
    const hit = findProfileRecord(v, id, depth + 1);
    if (hit) return hit;
  }
  return null;
}

function textOf(selector) {
  const el = document.querySelector(selector);
  const t = el?.textContent?.replace(/\s+/g, " ").trim();
  return t ? t : null;
}

/** A heading or title as LinkedIn prints it → just the person's name:
 * drops a trailing degree badge ("· 2nd", "• 3rd+"), a pronouns suffix
 * ("(He/Him)"), and LinkedIn's own decorations. */
function cleanName(text) {
  if (!text) return null;
  let t = text.replace(/\s+/g, " ").trim();
  t = t.replace(/^\(\d+\)\s*/, ""); // "(3) Name | LinkedIn" — the unread count
  t = t.replace(/\s*\|\s*LinkedIn\s*$/i, "");
  t = t.replace(/\s*[·•|]\s*(1st|2nd|3rd\+?)\b.*$/i, "");
  // Pronouns are "(He/Him)"-shaped — never a bare parenthetical, which
  // would strip "(Hernandez)" off a name.
  t = t.replace(/\s*\([a-z]+\/[a-z]+(?:\/[a-z]+)?\)\s*$/i, "");
  t = t.trim();
  return t && !/^linkedin$/i.test(t) ? t : null;
}

/** The og:* metas are server-rendered for the first profile loaded and
 * not refreshed when LinkedIn navigates in-page, so they may describe
 * the profile the owner came from. Trusted only while og:url names the
 * profile in the address bar. */
function currentOg(property) {
  const url = document.querySelector('meta[property="og:url"]')?.getAttribute("content");
  const id = profileIdFromLocation();
  if (url && id && !url.toLowerCase().includes(`/in/${id.toLowerCase()}`)) return null;
  return document.querySelector(`meta[property="${property}"]`)?.getAttribute("content") ?? null;
}

/** The name from wherever the current layout puts it. LinkedIn moves the
 * heading between redesigns (2026-09: it left <main>), but the document
 * title — which the SPA does keep current — has carried "Name | LinkedIn"
 * for years, and the og:title meta "Name - Headline | LinkedIn"; so those
 * are the last resort, title first. */
function readVisibleName() {
  const og = currentOg("og:title");
  const candidates = [
    textOf("main h1"),
    textOf("h1"),
    document.title,
    og ? og.split(" - ")[0] : null,
  ];
  for (const c of candidates) {
    const name = cleanName(c);
    if (name) return name;
  }
  return null;
}

/** "Name - Tech M&A, Evercore | LinkedIn" → "Tech M&A, Evercore", when the
 * DOM headline selector no longer matches. */
function readVisibleHeadline() {
  const dom = textOf("main .text-body-medium.break-words") ?? textOf("main .text-body-medium");
  if (dom) return dom;
  const og = currentOg("og:title");
  if (!og) return null;
  const parts = og.replace(/\s*\|\s*LinkedIn\s*$/i, "").split(" - ");
  return parts.length > 1 ? parts.slice(1).join(" - ").trim() || null : null;
}

function readProfile() {
  const publicIdentifier = profileIdFromLocation();
  if (!publicIdentifier) return null;
  // A "show all …" page has no profile heading: its h1 and title are the
  // list's ("Experience | Name"). It identifies the person by address only.
  // (`window.location`: this function has a local called `location`, the profile's.)
  if (/^\/in\/[^/]+\/details\//.test(window.location.pathname)) {
    return { publicIdentifier, firstName: null, lastName: null, fullName: null, headline: null, location: null };
  }

  let record = null;
  for (const code of document.querySelectorAll('code[id^="bpr-guid-"], code[id^="datalet-bpr-guid-"]')) {
    let data;
    try {
      data = JSON.parse(code.textContent);
    } catch {
      continue;
    }
    const hit = findProfileRecord(data, publicIdentifier);
    if (!hit) continue;
    record = { ...(record ?? {}), ...hit };
  }

  // The visible page, for client-side navigations where the blobs
  // describe whoever the tab was first opened on — and for layouts the
  // selectors above predate (the 2026-09 redesign moved the heading).
  const fullName = readVisibleName();
  const headline = readVisibleHeadline();
  const location =
    textOf("main .text-body-small.inline.t-black--light.break-words") ??
    textOf("main .text-body-small.inline.break-words");

  const structuredName = record && (record.firstName || record.lastName);
  return {
    publicIdentifier,
    firstName: structuredName ? (record.firstName ?? null) : null,
    lastName: structuredName ? (record.lastName ?? null) : null,
    fullName,
    headline: record?.headline ?? record?.occupation ?? headline,
    location: (record ? extractLocationFrom(record) : null) ?? location,
  };
}

// ---------- career history on the page (SPEC §9c, 2026-11-19) ----------
//
// Experience, Education and About as the lines of text the owner can
// see. Nothing is requested and nothing is interpreted here: which line
// is a title, an employer or a date is decided on the server, so a
// layout change is fixed there. A page that yields nothing says so in
// the popup rather than passing for a profile with no history.

const SECTION_HEADINGS = {
  experience: ["experience", "expérience", "experiencia", "berufserfahrung"],
  education: ["education", "formation", "éducation", "educación", "ausbildung"],
  about: ["about", "infos", "à propos", "acerca de", "info"],
};

function findSection(kind) {
  const anchor = document.getElementById(kind);
  const viaAnchor = anchor?.closest("section");
  if (viaAnchor) return viaAnchor;
  for (const h of document.querySelectorAll("main section h2, main section h3")) {
    // LinkedIn prints a heading twice (once for screen readers), so it
    // reads "ExperienceExperience": match on how it starts.
    const t = (h.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    if (SECTION_HEADINGS[kind].some((w) => t.startsWith(w))) return h.closest("section");
  }
  return null;
}

/** The lines of one entry, leaving out what belongs to entries nested in `skip`. */
function entryLines(node, skip) {
  const inSkipped = (el) => skip.some((s) => s !== node && s.contains(el));
  // Each visible line is its own aria-hidden span; the outermost ones are the lines.
  const spans = [...node.querySelectorAll('span[aria-hidden="true"]')].filter(
    (el) => !inSkipped(el) && !el.parentElement?.closest('span[aria-hidden="true"]') && !el.closest("button")
  );
  let lines = spans.map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
  if (lines.length === 0) {
    // A layout without those spans: the text as laid out, up to where a nested entry begins.
    const own = (node.innerText ?? "").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
    const firstNested = skip.map((s) => ((s.innerText ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? null)).find(Boolean);
    const cut = firstNested ? own.indexOf(firstNested) : -1;
    lines = cut === -1 ? own : own.slice(0, cut);
  }
  return lines.slice(0, 60).map((l) => l.slice(0, 4000));
}

/** The entries of a list section: each top-level item, with the items nested directly under it. */
function sectionEntries(container) {
  if (!container) return [];
  const items = [...container.querySelectorAll("li")];
  const parentItem = (li) => {
    const p = li.parentElement?.closest("li");
    return p && container.contains(p) ? p : null;
  };
  const top = items.filter((li) => parentItem(li) === null);
  return top.slice(0, 80).map((li) => {
    const direct = items.filter((c) => parentItem(c) === li);
    return {
      lines: entryLines(li, direct),
      children: direct.slice(0, 30).map((c) => ({ lines: entryLines(c, []) })),
    };
  });
}

function readSections() {
  const path = location.pathname;
  // "Show all experiences" opens a page that is only that list.
  const details = path.match(/^\/in\/[^/]+\/details\/(experience|education)\b/);
  if (details) {
    // The list is the page's one section; anything else in <main> is not part of it.
    const main = document.querySelector("main");
    const list = main?.querySelector("section") ?? main;
    return {
      page: "details",
      experience: details[1] === "experience" ? sectionEntries(list) : [],
      education: details[1] === "education" ? sectionEntries(list) : [],
      about: null,
    };
  }
  const about = findSection("about");
  return {
    page: "profile",
    experience: sectionEntries(findSection("experience")),
    education: sectionEntries(findSection("education")),
    about: about ? entryLines(about, []).join("\n").slice(0, 8000) : null,
  };
}

// ---------- the open conversation (SPEC §9c messaging) ----------
//
// Read from the DOM of the thread the owner is looking at. Nothing is
// requested; the messages are on screen because the owner opened them.
// LinkedIn only shows a time on each message and a date heading between
// days, so timestamps are the heading plus the time, in the tab's own
// timezone. Structure over exact class names where possible, and zero
// messages is an error — a layout change must look like one.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** "Today" / "Yesterday" / "Monday" / "Sep 1" / "Aug 30, 2025" → local midnight. */
function parseDateHeading(text, now = new Date()) {
  const t = text.trim().toLowerCase().replace(/\.$/, "");
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (t === "today") return day;
  if (t === "yesterday") return new Date(day.getTime() - 86400e3);
  const wd = WEEKDAYS.indexOf(t);
  if (wd >= 0) {
    let back = (day.getDay() - wd + 7) % 7;
    if (back === 0) back = 7;
    return new Date(day.getTime() - back * 86400e3);
  }
  const m = t.match(/^([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/);
  if (m && MONTHS.includes(m[1])) {
    const month = MONTHS.indexOf(m[1]);
    const d = new Date(m[3] ? Number(m[3]) : now.getFullYear(), month, Number(m[2]));
    if (!m[3] && d > now) d.setFullYear(d.getFullYear() - 1);
    return d;
  }
  const dmy = t.match(/^(\d{1,2})\s+([a-z]{3})[a-z]*(?:\s+(\d{4}))?$/);
  if (dmy && MONTHS.includes(dmy[2])) {
    const d = new Date(dmy[3] ? Number(dmy[3]) : now.getFullYear(), MONTHS.indexOf(dmy[2]), Number(dmy[1]));
    if (!dmy[3] && d > now) d.setFullYear(d.getFullYear() - 1);
    return d;
  }
  return null;
}

/** "10:42 AM" / "22:05" → minutes since midnight, or null. */
function parseClock(text) {
  const m = (text ?? "").trim().match(/(\d{1,2}):(\d{2})\s*([ap]\.?m\.?)?/i);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const ap = m[3]?.toLowerCase().replace(/\./g, "");
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  return h * 60 + min;
}

function profileIdFromHref(href) {
  const m = (href ?? "").match(/linkedin\.com\/in\/([^/?#]+)|^\/in\/([^/?#]+)/i);
  const id = m ? (m[1] ?? m[2]) : null;
  return id ? decodeURIComponent(id).toLowerCase() : null;
}

function readConversation() {
  const thread = location.pathname.match(/\/messaging\/thread\/([^/]+)\/?/);
  if (!thread) return null;
  const conversationId = decodeURIComponent(thread[1]);

  // Who the thread is with: the header's profile link, or its title.
  const header =
    document.querySelector(".msg-thread .msg-entity-lockup, .msg-thread__link-to-profile, .msg-thread header") ??
    document.querySelector(".msg-thread");
  const headerLink = header?.querySelector('a[href*="/in/"]') ?? document.querySelector('.msg-thread a[href*="/in/"]');
  const counterpartPublicIdentifier = profileIdFromHref(headerLink?.getAttribute("href"));
  const counterpartName =
    textOf(".msg-thread .msg-entity-lockup__entity-title") ??
    textOf(".msg-thread h2") ??
    headerLink?.textContent?.replace(/\s+/g, " ").trim() ??
    null;
  if (!counterpartName) {
    throw new Error("Couldn't read who this conversation is with — LinkedIn's messaging layout may have changed.");
  }

  const list = document.querySelector(".msg-s-message-list-content, .msg-s-message-list");
  if (!list) throw new Error("No message list on this page — open a conversation first.");

  const now = new Date();
  let day = null;
  let lastSender = null; // { id, name }
  let lastMinutes = null;
  const messages = [];
  for (const item of list.querySelectorAll("li, .msg-s-message-list__event")) {
    const heading = item.querySelector("time.msg-s-message-list__time-heading, .msg-s-message-list__time-heading");
    if (heading && heading.closest("li, .msg-s-message-list__event") === item) {
      day = parseDateHeading(heading.textContent) ?? day;
    }
    for (const ev of item.querySelectorAll(".msg-s-event-listitem")) {
      const body = ev.querySelector(".msg-s-event-listitem__body, .msg-s-event__content p");
      if (!body) continue;
      const meta = ev.querySelector(".msg-s-message-group__meta");
      if (meta) {
        const link = meta.querySelector('a[href*="/in/"]');
        lastSender = {
          id: profileIdFromHref(link?.getAttribute("href")),
          name: meta.querySelector(".msg-s-message-group__name")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
        };
        lastMinutes = parseClock(meta.querySelector("time")?.textContent) ?? lastMinutes;
      }
      if (!day || lastMinutes === null || !lastSender) continue;
      const fromCounterpart =
        (counterpartPublicIdentifier && lastSender.id === counterpartPublicIdentifier) ||
        (!counterpartPublicIdentifier && lastSender.name && lastSender.name === counterpartName);
      const occurredAt = day.getTime() + lastMinutes * 60e3;
      const text = body.textContent?.replace(/\s+/g, " ").trim() ?? "";
      messages.push({
        direction: fromCounterpart ? "inbound" : "outbound",
        occurredAt: Math.min(occurredAt, now.getTime()),
        text: text ? text.slice(0, 4000) : null,
      });
    }
  }
  if (messages.length === 0) {
    throw new Error("No messages could be read from this thread — LinkedIn's messaging layout may have changed.");
  }
  return {
    conversationId,
    counterpartName,
    counterpartPublicIdentifier,
    counterpartProfileUrl: counterpartPublicIdentifier ? `https://www.linkedin.com/in/${counterpartPublicIdentifier}` : null,
    messages,
  };
}

/** Start a run, keep the `run` record honest to the end, and answer the
 * popup if it is still open to hear. Progress reports go to the record
 * (the popup watches storage), not to the popup directly. */
function launch(kind, fn, sendResponse) {
  const noop = () => {};
  beginRun(kind)
    .then(() => fn(noop))
    .then(async (result) => {
      await endRun({ status: result?.stopped ? "stopped" : "done", result });
      sendResponse({ ok: true, result });
    })
    .catch(async (err) => {
      const error = String(err?.message ?? err);
      await endRun({ status: "error", error });
      sendResponse({ ok: false, error });
    });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "startSync") {
    launch("sync", runSync, sendResponse);
    return true; // async response
  }
  if (msg?.type === "startEnrich") {
    launch("enrich", runEnrich, sendResponse);
    return true;
  }
  if (msg?.type === "stop") {
    stopRequested = true;
    sendResponse({ ok: true, active });
    return false;
  }
  if (msg?.type === "isRunning") {
    sendResponse({ ok: true, active });
    return false;
  }
  if (msg?.type === "readConversation") {
    try {
      sendResponse({ ok: true, conversation: readConversation() });
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message ?? err) });
    }
    return false;
  }
  if (msg?.type === "readProfile") {
    try {
      sendResponse({ ok: true, profile: readProfile(), sections: readSections() });
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message ?? err) });
    }
    return false;
  }
  return false;
});

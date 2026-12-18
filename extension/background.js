// Service worker: the only part that talks to Rolo.
//
// Content scripts are subject to CORS as the page's origin, so a request
// from linkedin.com to localhost would be blocked. Extension service
// workers with host_permissions are not, which is why the relay lives here.
//
// It also owns the toolbar badge, driven off the same `run` record the
// content script writes for the popup — one state, two readers.

const DEFAULTS = { roloUrl: "http://localhost:3000", token: "" };

async function settings() {
  return { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
}

async function callRolo(path, { method = "POST", body } = {}) {
  const { roloUrl, token } = await settings();
  if (!token) {
    return { ok: false, unpaired: true, error: "No pairing token — set it in the extension popup." };
  }
  let res;
  try {
    res = await fetch(`${roloUrl.replace(/\/+$/, "")}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        authorization: `Bearer ${token}`,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    return { ok: false, unreachable: true, error: `Can't reach Rolo at ${roloUrl}. Is it running?` };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // 404/405 on an extension route means the server predates this popup:
    // the route (or its GET) doesn't exist there yet. Name it, because the
    // fix is on the Rolo side and "HTTP 405" sends people to the wrong place.
    const mismatch = res.status === 404 || res.status === 405;
    return {
      ok: false,
      status: res.status,
      unauthorized: res.status === 401,
      mismatch,
      error:
        res.status === 401
          ? "Rolo rejected the pairing token — copy it again from Settings."
          : mismatch
            ? `Rolo answered HTTP ${res.status}: the server is older than this extension. Update Rolo (git pull, then docker compose up -d --build) and try again.`
            : (data.error ?? `Rolo returned HTTP ${res.status}.`),
    };
  }
  return { ok: true, ...data };
}

const postToRolo = (body, path = "/api/linkedin/extension") => callRolo(path, { body });

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "status") {
    // Read-only: pairing check + last sync + profile trickle progress.
    callRolo("/api/linkedin/extension", { method: "GET" }).then(sendResponse);
    return true;
  }
  if (msg?.type === "lookup") {
    callRolo(`/api/linkedin/extension/lookup?id=${encodeURIComponent(msg.id)}`, { method: "GET" }).then(
      sendResponse
    );
    return true;
  }
  if (msg?.type === "capture") {
    callRolo("/api/linkedin/extension/capture", { body: { profile: msg.profile, ...(msg.sections ? { sections: msg.sections } : {}) } }).then(sendResponse);
    return true;
  }
  if (msg?.type === "logConversation") {
    callRolo("/api/linkedin/extension/messages", { body: { conversation: msg.conversation } }).then(sendResponse);
    return true;
  }
  if (msg?.type === "page") {
    postToRolo({ sessionId: msg.sessionId, page: msg.payload }).then(sendResponse);
    return true;
  }
  if (msg?.type === "done") {
    postToRolo({ sessionId: msg.sessionId, done: true }).then((r) =>
      sendResponse(r.ok ? { ok: true, result: r } : r)
    );
    return true;
  }
  if (msg?.type === "enrichNext") {
    // v: 2 = this extension reads whole profiles (SPEC §9d); `career:
    // false` asks for places only, when no whole-profile request works.
    postToRolo({ action: "next", v: 2, career: msg.career !== false, batchSize: msg.batchSize }, "/api/linkedin/enrich").then(
      sendResponse
    );
    return true;
  }
  if (msg?.type === "enrichProfile") {
    postToRolo({ action: "profile", v: 2, publicIdentifier: msg.publicIdentifier, payload: msg.payload }, "/api/linkedin/enrich").then(
      sendResponse
    );
    return true;
  }
  if (msg?.type === "enrichMissing") {
    postToRolo({ action: "missing", v: 2, identifiers: msg.identifiers }, "/api/linkedin/enrich").then(sendResponse);
    return true;
  }
  if (msg?.type === "enrichUnreadable") {
    postToRolo({ action: "unreadable", v: 2, payload: msg.payload, detail: msg.detail }, "/api/linkedin/enrich").then(sendResponse);
    return true;
  }
  if (msg?.type === "enrichResult") {
    postToRolo({ action: "result", results: msg.results }, "/api/linkedin/enrich").then(
      sendResponse
    );
    return true;
  }
  return false;
});

// ---------- toolbar badge ----------
//
// The popup is closed most of the time a sync runs. The badge is the
// glanceable version: a page count while it runs, a tick when it lands,
// a bang when it didn't. Cleared the next time the popup opens.

const BADGE = {
  running: "#4f46e5",
  done: "#059669",
  stopped: "#71717a",
  error: "#dc2626",
};

function badgeFor(run) {
  if (!run) return { text: "", color: BADGE.stopped };
  if (run.status === "running") {
    const p = run.progress ?? {};
    const n = run.kind === "sync" ? p.page : p.attempted;
    return { text: n ? String(n) : "…", color: BADGE.running };
  }
  if (run.status === "done") return { text: "✓", color: BADGE.done };
  if (run.status === "stopped") return { text: "■", color: BADGE.stopped };
  return { text: "!", color: BADGE.error };
}

async function paintBadge(run) {
  const { text, color } = badgeFor(run);
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.run) paintBadge(changes.run.newValue).catch(() => {});
});

// A service worker restarts often; repaint from stored state on wake so
// the badge never lies about a run that is still going.
chrome.storage.local.get("run").then(({ run }) => paintBadge(run)).catch(() => {});

// ---------- scheduled runs (opt-in) ----------
//
// "Remember to click" is the failure mode of a manual sync. With its
// toggle on, a chrome.alarms alarm fires — weekly for the connection
// sync, daily for the profile trickle (0.5.0) — and runs it in a LinkedIn
// tab: an existing one, or a background one it opens and closes again.
// Pacing and the daily budget are the content script's and Rolo's, and
// unchanged: the daily run reads what one click would have read. If the
// owner isn't logged in, the content script fails on the missing session
// cookie and the badge goes red; nothing retries, nothing works around
// it. Off by default: opening a tab unprompted is a bigger ask than
// answering a click.

const ALARM = "rolo-weekly-sync";
const WEEK_MINUTES = 7 * 24 * 60;
const CONNECTIONS_URL = "https://www.linkedin.com/mynetwork/invite-connect/connections/";
const DAILY_ALARM = "rolo-daily-profiles";
const DAY_MINUTES = 24 * 60;

const SCHEDULED = {
  sync: { alarm: ALARM, period: WEEK_MINUTES, first: 1, toggle: "autoSync", last: "autoSyncLastAt", message: "startSync", name: "Scheduled sync" },
  enrich: { alarm: DAILY_ALARM, period: DAY_MINUTES, first: 2, toggle: "autoEnrich", last: "autoEnrichLastAt", message: "startEnrich", name: "The daily profile run" },
};

async function applySchedule(kind, enabled) {
  const plan = SCHEDULED[kind];
  if (!enabled) {
    await chrome.alarms.clear(plan.alarm);
    return null;
  }
  const existing = await chrome.alarms.get(plan.alarm);
  if (existing) return existing.scheduledTime;
  // First run soon — a toggle flip should visibly do something — then on its period.
  await chrome.alarms.create(plan.alarm, { delayInMinutes: plan.first, periodInMinutes: plan.period });
  return (await chrome.alarms.get(plan.alarm))?.scheduledTime ?? null;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** A tab whose content script answers, or null. */
async function contentReady(tabId) {
  for (let i = 0; i < 20; i++) {
    const r = await chrome.tabs.sendMessage(tabId, { type: "isRunning" }).catch(() => null);
    if (r?.ok) return r;
    await sleep(1000);
  }
  return null;
}

async function runScheduled(kind) {
  const plan = SCHEDULED[kind];
  const stored = await chrome.storage.local.get([plan.toggle, "run"]);
  const run = stored.run;
  if (!stored[plan.toggle]) return;
  if (run?.status === "running") {
    // Never stack a second run — but a record can say "running" long
    // after its tab was closed, and used to switch the weekly sync off
    // for good. If no LinkedIn tab has a run going, the record is stale.
    const tabs = await chrome.tabs.query({ url: "https://www.linkedin.com/*" });
    const answers = await Promise.all(
      tabs.map((t) => chrome.tabs.sendMessage(t.id, { type: "isRunning" }).then((r) => Boolean(r?.active)).catch(() => false))
    );
    if (answers.some(Boolean)) return;
    await chrome.storage.local.set({
      run: {
        ...run,
        status: "error",
        error: "The run was interrupted — the LinkedIn tab closed or reloaded. Nothing was half-written.",
        updatedAt: Date.now(),
      },
    });
  }
  const { token } = await settings();
  if (!token) return;

  let [tab] = await chrome.tabs.query({ url: "https://www.linkedin.com/*" });
  let opened = false;
  if (!tab) {
    tab = await chrome.tabs.create({ url: CONNECTIONS_URL, active: false });
    opened = true;
  }
  let ready = await contentReady(tab.id);
  if (!ready && !opened) {
    // An existing tab whose content script doesn't answer is one Chrome
    // discarded to save memory, or one loaded before the extension was
    // last reloaded (the old script is orphaned). A reload fixes both;
    // it's the owner's own tab, but reloading linkedin.com is harmless.
    await chrome.tabs.reload(tab.id).catch(() => {});
    ready = await contentReady(tab.id);
  }
  if (!ready) {
    await chrome.storage.local.set({
      run: {
        kind,
        status: "error",
        error: `${plan.name} couldn't reach the LinkedIn tab, even after reloading it — open linkedin.com once, logged in, and the next run will use it.`,
        updatedAt: Date.now(),
      },
    });
    return;
  }
  if (ready.active) return; // the owner started one by hand — leave it
  // Fire and forget: the run reports through the `run` record.
  chrome.tabs.sendMessage(tab.id, { type: plan.message }).catch(() => {});
  await chrome.storage.local.set({ [plan.last]: Date.now(), autoOpenedTab: opened ? { id: tab.id, kind } : null });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  const kind = Object.keys(SCHEDULED).find((k) => SCHEDULED[k].alarm === alarm.name);
  if (kind) runScheduled(kind).catch((err) => console.error(`[rolo] scheduled ${kind}:`, err));
});

// A scheduled run that opened its own tab closes it again once done, so
// the owner doesn't wake up to a stray LinkedIn tab.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local" || !changes.run) return;
  const run = changes.run.newValue;
  if (!run || run.status === "running") return;
  const { autoOpenedTab } = await chrome.storage.local.get("autoOpenedTab");
  if (autoOpenedTab && run.kind === autoOpenedTab.kind && run.status !== "error") {
    await chrome.tabs.remove(autoOpenedTab.id).catch(() => {});
    await chrome.storage.local.set({ autoOpenedTab: null });
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "setAutoSync" || msg?.type === "setAutoEnrich") {
    const kind = msg.type === "setAutoSync" ? "sync" : "enrich";
    chrome.storage.local
      .set({ [SCHEDULED[kind].toggle]: Boolean(msg.enabled) })
      .then(() => applySchedule(kind, Boolean(msg.enabled)))
      .then((next) => sendResponse({ ok: true, next }));
    return true;
  }
  if (msg?.type === "autoSyncStatus" || msg?.type === "autoEnrichStatus") {
    const plan = SCHEDULED[msg.type === "autoSyncStatus" ? "sync" : "enrich"];
    chrome.storage.local.get([plan.toggle, plan.last]).then(async (stored) => {
      const alarm = stored[plan.toggle] ? await chrome.alarms.get(plan.alarm) : null;
      sendResponse({ ok: true, enabled: Boolean(stored[plan.toggle]), next: alarm?.scheduledTime ?? null, last: stored[plan.last] ?? null });
    });
    return true;
  }
  return false;
});

// Alarms survive browser restarts but not an extension reload; re-arm
// from the stored toggles on every worker start.
chrome.storage.local
  .get(["autoSync", "autoEnrich"])
  .then(({ autoSync, autoEnrich }) => Promise.all([applySchedule("sync", Boolean(autoSync)), applySchedule("enrich", Boolean(autoEnrich))]))
  .catch(() => {});

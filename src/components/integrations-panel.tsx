"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  disconnectIntegrationAction,
  saveIntegrationCredsAction,
  setEnrichDailyCapAction,
  setEnrichEnabledAction,
  setGeocodeEnabledAction,
  setMapboxTokenAction,
  syncNowAction,
  updateMyAddressesAction,
  type EnrichStatus,
  type GeocodeStatus,
  type IntegrationStatus,
  type SyncRunSummary,
} from "@/server/integrations";
import type { ConnectNotice } from "@/lib/sync/connect-errors";
import { MAX_DAILY_CAP } from "@/lib/linkedin/enrich";

// Settings → Integrations: connect/disconnect Google + LinkedIn, view
// sync health (cursors, last runs, errors), trigger a sync now.

function timeAgo(ms: number): string {
  const mins = Math.round((Date.now() - ms) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function RunRow({ run }: { run: SyncRunSummary }) {
  let detail = "";
  try {
    const stats = JSON.parse(run.statsJson ?? "{}") as Record<string, unknown>;
    detail = Object.entries(stats)
      .filter(([, v]) => typeof v === "number" && v !== 0)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ");
  } catch {
    // ignore
  }
  return (
    <li className="flex items-baseline gap-2 text-xs">
      <span
        className={
          run.status === "success"
            ? "text-emerald-600 dark:text-emerald-400"
            : run.status === "running"
              ? "text-muted-foreground"
              : run.status === "partial"
                ? "text-amber-600 dark:text-amber-400" // paused, not failed
                : "text-red-600 dark:text-red-400"
        }
      >
        {run.status}
      </span>
      <span className="min-w-0 text-muted-foreground">
        {run.kind} · {timeAgo(run.startedAt)}
        {detail ? ` · ${detail}` : ""}
        {/* Failures are for diagnosing: show the whole message, wrapped
            and selectable, rather than truncating exactly where the
            useful part starts. */}
        {run.error ? (
          <span className="mt-0.5 block whitespace-pre-wrap break-words font-mono text-xs text-red-600 dark:text-red-400">
            {run.error}
          </span>
        ) : null}
      </span>
    </li>
  );
}

function CredsForm({
  provider,
  configured,
  hint,
}: {
  provider: "google" | "linkedin";
  configured: boolean;
  hint: string;
}) {
  const [pending, start] = useTransition();
  const [saved, setSaved] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">{hint}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Input
          placeholder={configured ? "Client ID (saved)" : "Client ID"}
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          className="w-56"
        />
        <Input
          placeholder={configured ? "Client secret (saved)" : "Client secret"}
          type="password"
          value={clientSecret}
          onChange={(e) => setClientSecret(e.target.value)}
          className="w-56"
        />
        <Button
          size="sm"
          variant="outline"
          disabled={pending || (!clientId && !clientSecret)}
          onClick={() =>
            start(async () => {
              await saveIntegrationCredsAction({
                provider,
                clientId,
                clientSecret,
              });
              setSaved(true);
              setClientId("");
              setClientSecret("");
            })
          }
        >
          {pending ? "Saving…" : "Save"}
        </Button>
        {saved && <span className="text-xs text-muted-foreground">Saved.</span>}
      </div>
    </div>
  );
}

function SyncNowButton({
  kind,
  label,
}: {
  kind: "gmail" | "calendar" | "linkedin";
  label: string;
}) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const res = await syncNowAction({ kind });
            setResult(res.error ?? res.summary ?? null);
          })
        }
      >
        {pending ? "Syncing…" : label}
      </Button>
      {result && (
        <span className="text-xs text-muted-foreground">{result}</span>
      )}
    </span>
  );
}

function StatusBadge({ status }: { status: string | null }) {
  if (!status) return null;
  const cls =
    status === "active"
      ? "text-emerald-600 dark:text-emerald-400"
      : "text-red-600 dark:text-red-400";
  return <span className={`text-xs font-medium ${cls}`}>{status}</span>;
}

function GoogleCard({ data }: { data: IntegrationStatus }) {
  const [pending, start] = useTransition();
  const [addresses, setAddresses] = useState(data.myAddresses.join(", "));
  const [addressMsg, setAddressMsg] = useState<string | null>(null);
  return (
    <div className="space-y-2.5 rounded-md border border-border p-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-medium">Google</h3>
          <StatusBadge status={data.status} />
        </div>
        {data.connected ? (
          <span className="flex items-center gap-1">
            {data.status !== "active" && (
              <Button size="sm" asChild>
                <a href="/api/google/connect">Reconnect</a>
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                if (
                  window.confirm(
                    "Disconnect Google? Syncing stops and Rolo forgets where it had got to — connecting again later re-reads two years of mail. What is already on your timelines stays."
                  )
                ) {
                  start(() => disconnectIntegrationAction({ provider: "google" }));
                }
              }}
            >
              Disconnect
            </Button>
          </span>
        ) : (
          <Button size="sm" disabled={!data.credsConfigured} asChild>
            <a href="/api/google/connect">Connect Google</a>
          </Button>
        )}
      </div>
      {data.connected && data.status !== "active" && (
        <p className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-foreground">
          Google has stopped accepting Rolo&rsquo;s sign-in, so nothing new is arriving. Choose{" "}
          <strong>Reconnect</strong> and sign in to the same Google account: syncing carries on from where it
          stopped and nothing is read again. (There is no need to disconnect first.)
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Gmail metadata (senders, subjects, timestamps — never message bodies)
        and read-only Calendar. Emails you send and meetings you attend become
        interactions automatically.
      </p>
      {!data.connected && data.credsFromOperator && (
        <div className="space-y-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          <p className="font-medium text-foreground">What you will see when you connect</p>
          <ol className="list-decimal space-y-1 pl-4">
            <li>Google asks which account to use.</li>
            <li>
              Then a page saying <em>&ldquo;Google hasn&rsquo;t verified this app&rdquo;</em>. That is expected while
              Rolo is in private testing with a few invited people. Choose <strong>Advanced</strong>, then{" "}
              <strong>Go to Rolo</strong>.
            </li>
            <li>
              Tick <strong>both</strong> boxes — mail and calendar — and continue. Rolo reads who you wrote to,
              when, and the subject line, and your calendar. It never reads the text of a message.
            </li>
          </ol>
        </div>
      )}
      {!data.connected && !data.credsFromOperator && (
        <CredsForm
          provider="google"
          configured={data.credsConfigured}
          hint="Create an OAuth client (Web application) in Google Cloud Console with redirect URI <your-rolo-url>/api/google/callback, enable the Gmail and Calendar APIs, then paste the client ID and secret."
        />
      )}
      {data.connected && (
        <div className="space-y-2 text-xs text-muted-foreground">
          <p>
            {data.accountEmail} ·{" "}
            {data.gmailBackfillDone
              ? `mail cursor ${data.gmailHistoryId ?? "—"}`
              : "backfill in progress"}{" "}
            · calendar {data.calendarSyncToken ? "incremental" : "first sync pending"}
          </p>
          {data.lastError && (
            <p className="text-red-600 dark:text-red-400">{data.lastError}</p>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            <Input
              value={addresses}
              onChange={(e) => setAddresses(e.target.value)}
              className="w-80"
              placeholder="you@gmail.com, alias@work.com"
            />
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await updateMyAddressesAction({ addresses });
                  setAddressMsg(
                    r.error
                      ? r.error
                      : r.rescan
                        ? "Saved. Mail is being rescanned from the newest message so every email's direction reflects the new list — a couple of hours at Google's pace."
                        : "Saved — no change."
                  );
                })
              }
            >
              Save my addresses
            </Button>
          </div>
          {addressMsg && <p className="text-foreground">{addressMsg}</p>}
          <p>
            “My addresses” decide email direction — add every alias you send
            from. Changing the list rescans your mail from the start.
          </p>
          <div className="flex gap-2">
            <SyncNowButton kind="gmail" label="Sync mail now" />
            <SyncNowButton kind="calendar" label="Sync calendar now" />
          </div>
          <ul className="space-y-0.5">
            {data.recentRuns.map((r) => (
              <RunRow key={r.id} run={r} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function LinkedInCard({ data }: { data: IntegrationStatus }) {
  const [pending, start] = useTransition();
  const hasConnections = data.linkedinDomains.includes("CONNECTIONS");
  return (
    <div className="space-y-2.5 rounded-md border border-border p-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-medium">LinkedIn (automatic)</h3>
          <StatusBadge status={data.status} />
        </div>
        {data.connected ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() =>
              start(() =>
                disconnectIntegrationAction({ provider: "linkedin" })
              )
            }
          >
            Disconnect
          </Button>
        ) : (
          <Button size="sm" disabled={!data.credsConfigured} asChild>
            <a href="/api/linkedin/connect">Connect LinkedIn</a>
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Official Member Data Portability API (EU/EEA/Switzerland accounts):
        refreshes your connections weekly without the ZIP ritual, feeding the
        same import engine — job changes included. The ZIP upload keeps
        working either way and remains the only source of message history.
      </p>
      {!data.connected && (
        <CredsForm
          provider="linkedin"
          configured={data.credsConfigured}
          hint="Create an app at developer.linkedin.com, add the 'Member Data Portability API (Member)' product, set redirect URI <your-rolo-url>/api/linkedin/callback, then paste the client ID and secret."
        />
      )}
      {data.connected && (
        <div className="space-y-2 text-xs text-muted-foreground">
          <p>
            Snapshot domains:{" "}
            {data.linkedinDomains.length > 0
              ? data.linkedinDomains.join(", ")
              : "not discovered yet (LinkedIn prepares the archive after consent — try a sync in a few minutes)"}
          </p>
          {data.connected && data.linkedinDomains.length > 0 && !hasConnections && (
            <p className="text-red-600 dark:text-red-400">
              This app can’t pull CONNECTIONS — keep using the ZIP import.
            </p>
          )}
          {data.linkedinSnapshotAt && (
            <p>Last snapshot: {timeAgo(data.linkedinSnapshotAt)}</p>
          )}
          {data.lastError && (
            <p className="text-red-600 dark:text-red-400">{data.lastError}</p>
          )}
          <SyncNowButton kind="linkedin" label="Sync connections now" />
          <ul className="space-y-0.5">
            {data.recentRuns.map((r) => (
              <RunRow key={r.id} run={r} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ExtensionPairing({
  token,
  enrich,
}: {
  token: string;
  enrich: EnrichStatus;
}) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <div className="flex items-baseline justify-between">
        <h3 className="text-[13px] font-medium">Browser extension</h3>
        <span className="text-xs text-muted-foreground">
          the only LinkedIn sync that works
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        LinkedIn is behind Cloudflare bot management, which fingerprints the
        TLS handshake — so a server-side sync is refused before it sends a
        header. The extension runs inside your own Chrome, where the request
        genuinely is a browser request. Load it from the{" "}
        <code>extension/</code> folder via{" "}
        <code>chrome://extensions</code> → Developer mode → Load unpacked,
        then paste this token into its popup.
      </p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded border border-border bg-muted px-2 py-1 font-mono text-xs">
          {shown ? token : "•".repeat(32)}
        </code>
        <Button size="sm" variant="ghost" onClick={() => setShown((s) => !s)}>
          {shown ? "Hide" : "Show"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={async () => {
            await navigator.clipboard.writeText(token);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <EnrichControls data={enrich} />
    </div>
  );
}

/** Location backfill (SPEC §9d). Off by default: turning it on is the owner
 * accepting per-profile automated access, which is a bigger ask than the
 * connection list — so it needs a deliberate click, not a default. */
function EnrichControls({ data }: { data: EnrichStatus }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const [cap, setCap] = useState(String(data.dailyCap));
  const remaining = data.queued;
  // The server clamps to [1, MAX_DAILY_CAP] (SPEC §9d); the input mirrors
  // the clamped value back so the owner sees what was actually stored.
  const saveCap = () => {
    const next = Number(cap);
    if (!Number.isFinite(next) || next === data.dailyCap) {
      setCap(String(data.dailyCap));
      return;
    }
    start(async () => {
      const r = await setEnrichDailyCapAction({ cap: next });
      setCap(String(r.cap));
      router.refresh();
    });
  };
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <label className="flex items-start gap-2 text-xs">
        <input
          type="checkbox"
          className="mt-0.5"
          defaultChecked={data.enabled}
          disabled={pending}
          onChange={(e) =>
            start(async () => {
              await setEnrichEnabledAction({ enabled: e.target.checked });
              router.refresh();
            })
          }
        />
        <span>
          <span className="font-medium">Fill in profiles</span>
          <span className="block text-muted-foreground">
            The connections list carries a name and a headline, nothing
            else. Where someone is, the roles they have held and what they
            wrote under each, their schools and their About text are on
            their profile — one read per person. Capped at {data.dailyCap}/day;
            people you are working with first, then the firms you follow
            (people whose title does not say what they work on before the
            rest), then everyone else. Press “Fill in profiles” in the
            extension, or tick its daily box. Same terms as the sync:
            automated access breaches LinkedIn&apos;s User Agreement, and the
            account-restriction risk is yours.
          </span>
        </span>
      </label>
      <div className="flex items-center gap-2 pl-5 text-xs">
        <label htmlFor="enrich-daily-cap" className="text-muted-foreground">
          Profiles per day
        </label>
        <Input
          id="enrich-daily-cap"
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_DAILY_CAP}
          value={cap}
          disabled={pending}
          onChange={(e) => setCap(e.target.value)}
          onBlur={saveCap}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          className="h-7 w-20"
        />
        <span className="text-muted-foreground">
          up to {MAX_DAILY_CAP} · 4 s apart, so {MAX_DAILY_CAP} is about{" "}
          {Math.round((MAX_DAILY_CAP * 4) / 60)} minutes of browsing
        </span>
      </div>
      {data.linkedInContacts > 0 && (
        <p className="text-xs text-muted-foreground">
          {data.profilesRead} of {data.linkedInContacts} profiles read in full ·{" "}
          {data.withRoleDescriptions} with a role described in their own words ·{" "}
          {data.located} with a location
          {remaining > 0
            ? ` · ${remaining} to go, about ${Math.ceil(remaining / Math.max(1, data.dailyCap))} day${Math.ceil(remaining / Math.max(1, data.dailyCap)) === 1 ? "" : "s"} at this rate`
            : " · complete"}
        </p>
      )}
    </div>
  );
}

/** Nominatim city placement (SPEC §7a, decision #4). Off by default —
 * ticking it is the owner configuring the one optional third party that
 * ever sees a location string (and only ever the string). */
function GeocodeCard({ data }: { data: GeocodeStatus }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const left = Math.max(0, data.contactsWithLocation - data.contactsPlaced);
  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <div className="flex items-baseline justify-between">
        <h3 className="text-[13px] font-medium">City placement</h3>
        <span className="text-xs text-muted-foreground">
          OpenStreetMap · free, no account
        </span>
      </div>
      <label className="flex items-start gap-2 text-xs">
        <input
          type="checkbox"
          className="mt-0.5"
          defaultChecked={data.enabled}
          disabled={pending}
          onChange={(e) =>
            start(async () => {
              await setGeocodeEnabledAction({ enabled: e.target.checked });
              router.refresh();
            })
          }
        />
        <span>
          <span className="font-medium">Place cities with OpenStreetMap</span>
          <span className="block text-muted-foreground">
            Turns &ldquo;Zurich, Zurich, Switzerland&rdquo; into a pin on the
            map. Sends only the location text to Nominatim — never names,
            emails, or anything else — one lookup per second, each distinct
            place asked once. A full network takes an hour or two in the
            background.
          </span>
        </span>
      </label>
      {data.contactsWithLocation > 0 && (
        <p className="text-xs text-muted-foreground">
          {data.contactsPlaced} of {data.contactsWithLocation} contacts with a
          location are pinned
          {data.enabled && left > 0 ? ` · ${left} queued` : ""}
        </p>
      )}
    </div>
  );
}

/** Mapbox rendering (SPEC §7a, owner-amended 2026-08-24): paste a public
 * token → the map page swaps the bundled SVG for the interactive globe.
 * Clearing the token swaps it straight back. */
function MapboxCard({ configured }: { configured: boolean }) {
  const [pending, start] = useTransition();
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const save = (value: string) =>
    start(async () => {
      setError(null);
      const res = await setMapboxTokenAction({ token: value });
      if ("error" in res) {
        setError(res.error);
        return;
      }
      setToken("");
      router.refresh();
    });
  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <div className="flex items-baseline justify-between">
        <h3 className="text-[13px] font-medium">Map rendering</h3>
        <span className="text-xs text-muted-foreground">
          {configured ? "Mapbox globe" : "built-in map"}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        Paste a Mapbox <span className="font-medium">public token</span>{" "}
        (starts with <code>pk.</code>) and the Map tab becomes the
        interactive globe — zoom, pan, city-level tiles. Find it at{" "}
        <a
          href="https://account.mapbox.com/access-tokens/"
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2 hover:text-foreground"
        >
          account.mapbox.com → Access tokens
        </a>{" "}
        (the &ldquo;Default public token&rdquo; works). Tiles load in your
        browser with your token; pins still come from Rolo&rsquo;s own
        data. Clear it to go back to the built-in map.
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Input
          placeholder={configured ? "pk.… (saved)" : "pk.…"}
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className="w-72"
        />
        <Button
          size="sm"
          variant="outline"
          disabled={pending || token.trim() === ""}
          onClick={() => save(token)}
        >
          {pending ? "Saving…" : "Save"}
        </Button>
        {configured && (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => save("")}
          >
            Clear
          </Button>
        )}
        {error && <span className="text-xs text-destructive">{error}</span>}
      </div>
    </div>
  );
}

export function IntegrationsPanel({
  notice = null,
  google,
  linkedin,
  extensionToken,
  enrich,
  geocode,
  mapboxConfigured,
  hosted = false,
}: {
  /** Outcome of an OAuth round trip that just redirected back here. */
  notice?: ConnectNotice | null;
  /** Run for its user by an operator: no LinkedIn cards, no city lookup (SPEC §19). */
  hosted?: boolean;
  google: IntegrationStatus;
  linkedin: IntegrationStatus;
  extensionToken: string;
  enrich: EnrichStatus;
  geocode: GeocodeStatus;
  mapboxConfigured: boolean;
}) {
  return (
    <div className="space-y-3">
      {notice && (
        <p
          role={notice.kind === "error" ? "alert" : "status"}
          className={
            notice.kind === "error"
              ? "rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] leading-relaxed text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
              : "rounded-md border border-success/40 bg-success/10 px-3 py-2 text-[12px] text-foreground"
          }
        >
          {notice.text}
        </p>
      )}
      <GoogleCard data={google} />
      {!hosted && (
        <>
          <LinkedInCard data={linkedin} />
          <ExtensionPairing token={extensionToken} enrich={enrich} />
          <GeocodeCard data={geocode} />
        </>
      )}
      <MapboxCard configured={mapboxConfigured} />
    </div>
  );
}

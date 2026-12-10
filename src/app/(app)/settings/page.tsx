import { headers } from "next/headers";
import Link from "next/link";

import { ConnectorPanel } from "@/components/connector-panel";
import { CustomFieldsManager } from "@/components/custom-fields-manager";
import { DataPanel } from "@/components/data-panel";
import { IntegrationsPanel } from "@/components/integrations-panel";
import { isHosted } from "@/lib/hosted";
import { connectNotice } from "@/lib/sync/connect-errors";
import {
  GeneralSettings,
  KeepInTouchSettings,
  NotificationSettings,
} from "@/components/settings-form";
import { AUTOPILOT_PROMPT, runCountsLine } from "@/lib/agent/autopilot";
import { MCP_PATH, STATIC_CLIENT_ID } from "@/lib/agent/oauth";
import { requireAuth } from "@/lib/auth";
import { ownerTimezone } from "@/lib/settings";
import { formatInZone, localDateKey, now } from "@/lib/time";
import { cn } from "@/lib/utils";
import { listActiveGrants } from "@/server/agent/grants";
import { countQueuedAgentCalls, listRecentAgentCalls } from "@/server/agent/ledger";
import { autopilotStatus, listRuns } from "@/server/agent/runs";
import { agentWriteMode } from "@/server/agent/tools";
import { listCustomFields } from "@/server/custom-fields";
import { readDataStatus } from "@/server/data";
import { readIntegrations } from "@/server/integrations";
import { readAppSettings } from "@/server/settings";
import { publicOriginFromHeaders } from "@/server/sync/request-origin";

export const dynamic = "force-dynamic";

// Settings in the Dex anatomy (SPEC §12): a grouped sub-nav rail on the
// left, one section at a time in a centered column on the right — instead
// of every setting in one endless scroll. Sections are ?tab= links, so
// the whole shell stays server-rendered.

type SectionItem = {
  id: string;
  label: string;
  title: string;
  subtitle: string;
};

const SECTIONS: { group: string; items: SectionItem[] }[] = [
  {
    group: "Preferences",
    items: [
      { id: "general", label: "General", title: "General", subtitle: "Where you are, how phone numbers are read, and the address Rolo lives at." },
      { id: "keep-in-touch", label: "Keep in touch", title: "Keep in touch", subtitle: "How a backlog is spread over the coming days, and which birthdays you are reminded of." },
      { id: "notifications", label: "Notifications", title: "Notifications", subtitle: "The morning email, job-change emails, and the mail account they are sent from." },
    ],
  },
  {
    group: "Connections",
    items: [
      { id: "integrations", label: "Integrations", title: "Integrations", subtitle: isHosted() ? "Your calendar and email, and the map." : "Calendar and email, LinkedIn, and the map." },
      { id: "connector", label: "Claude connector", title: "Claude connector", subtitle: "Let your own Claude search Rolo and keep it up to date. You choose what it may change, and can disconnect it here at any time." },
    ],
  },
  {
    group: "Data",
    items: [
      { id: "data", label: "Backup & export", title: "Backup & export", subtitle: "Nightly backups, and everything you own as one download." },
      { id: "custom-fields", label: "Custom fields", title: "Custom fields", subtitle: "Fields of your own on every contact — filterable like the built-in ones." },
    ],
  },
];

const ALL_SECTIONS = SECTIONS.flatMap((g) => g.items);

export default async function SettingsPage({
  searchParams,
}: PageProps<"/settings">) {
  // Pages guard themselves — see contacts/page.tsx for why.
  await requireAuth();
  const params = await searchParams;
  const requested = typeof params.tab === "string" ? params.tab : "general";
  const section =
    ALL_SECTIONS.find((s) => s.id === requested) ?? ALL_SECTIONS[0];
  const tab = section.id;

  const initial = await readAppSettings();
  const fields = tab === "custom-fields" ? await listCustomFields() : [];
  const integrations = tab === "integrations" ? await readIntegrations() : null;
  const dataStatus = tab === "data" ? await readDataStatus() : null;
  // The connector address is the one the owner is looking at Rolo through.
  const connector =
    tab === "connector"
      ? (() => {
          const zone = ownerTimezone();
          const when = (ms: number) =>
            formatInZone(zone, ms, {
              day: "numeric",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
            });
          return {
            grants: listActiveGrants().map((g) => ({
              id: g.id,
              clientName: g.clientName,
              scope: g.scope,
              connectedAt: when(g.createdAt),
              lastUsed: g.lastUsedAt === null ? null : when(g.lastUsedAt),
            })),
            autopilot: (() => {
              const at = now();
              const status = autopilotStatus(at);
              const [latest] = listRuns(1, at);
              const finished = listRuns(5, at).find((r) => r.status === "success" || r.status === "partial");
              return {
                enabled: status.enabled,
                lastRun: finished
                  ? `${when(finished.finishedAt ?? finished.startedAt)} — ${finished.status === "partial" ? "stopped early" : "finished"} · ${runCountsLine(finished)}`
                  : null,
                lastRunFailed: latest !== undefined && latest.status === "failed",
                readFrom:
                  status.cursorFrom === "default"
                    ? `${when(status.cursor)} (a week back, until the first run reports)`
                    : `${when(status.cursor)}${status.cursorFrom === "owner" ? " (set by you)" : ""}`,
                readFromDay: localDateKey(zone, status.cursor),
                today: localDateKey(zone, at),
                prompt: AUTOPILOT_PROMPT,
              };
            })(),
            writeMode: agentWriteMode(),
            queued: countQueuedAgentCalls(),
            calls: listRecentAgentCalls(15).map((c) => ({
              id: c.id,
              tool: c.tool,
              status: c.status,
              summary: c.summary,
              error: c.error,
              at: when(c.createdAt),
            })),
          };
        })()
      : null;
  const origin = tab === "connector" ? publicOriginFromHeaders(await headers()) : "";

  return (
    <div className="flex min-h-screen flex-col md:h-screen md:min-h-0 md:flex-row">
      {/* Phone: the rail becomes a scrollable pill bar (SPEC §12). */}
      <div className="flex gap-1.5 overflow-x-auto border-b border-border px-3 py-2 md:hidden">
        {ALL_SECTIONS.map((item) => (
          <Link
            key={item.id}
            href={`/settings?tab=${item.id}`}
            className={cn(
              "shrink-0 rounded-full px-3 py-1 text-[12px] transition-colors",
              tab === item.id
                ? "bg-primary font-medium text-primary-foreground"
                : "bg-muted text-muted-foreground"
            )}
          >
            {item.label}
          </Link>
        ))}
      </div>
      <aside className="hidden w-52 shrink-0 space-y-5 overflow-y-auto border-r border-border px-3 py-4 md:block">
        <h1 className="px-2 text-sm font-semibold">Settings</h1>
        {SECTIONS.map((g) => (
          <div key={g.group}>
            <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {g.group}
            </p>
            <ul className="space-y-0.5">
              {g.items.map((item) => (
                <li key={item.id}>
                  <Link
                    href={`/settings?tab=${item.id}`}
                    className={cn(
                      "block rounded-md px-2 py-1.5 text-[13px] transition-colors",
                      tab === item.id
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                    )}
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </aside>

      <main className="min-w-0 flex-1 md:overflow-y-auto">
        <div className="mx-auto max-w-2xl px-4 py-6 md:px-6 md:py-8">
          <header className="mb-5">
            <h2 className="text-xl font-semibold tracking-tight">
              {section.title}
            </h2>
            <p className="mt-1 text-[13px] text-muted-foreground">
              {section.subtitle}
            </p>
          </header>

          {tab === "general" && <GeneralSettings initial={initial} />}
          {tab === "keep-in-touch" && <KeepInTouchSettings initial={initial} />}
          {tab === "notifications" && (
            <NotificationSettings initial={initial} />
          )}
          {tab === "integrations" && integrations && (
            <IntegrationsPanel
              notice={connectNotice(params)}
              google={integrations.google}
              linkedin={integrations.linkedin}
              extensionToken={integrations.extensionToken}
              enrich={integrations.enrich}
              geocode={integrations.geocode}
              mapboxConfigured={integrations.mapboxConfigured}
              hosted={integrations.hosted}
            />
          )}
          {tab === "connector" && connector && (
            <ConnectorPanel
              url={`${origin}${MCP_PATH}`}
              isHttps={origin.startsWith("https://")}
              staticClientId={STATIC_CLIENT_ID}
              grants={connector.grants}
              calls={connector.calls}
              writeMode={connector.writeMode}
              queued={connector.queued}
              autopilot={connector.autopilot}
            />
          )}
          {tab === "data" && dataStatus && <DataPanel status={dataStatus} />}
          {tab === "custom-fields" && <CustomFieldsManager fields={fields} />}
        </div>
      </main>
    </div>
  );
}

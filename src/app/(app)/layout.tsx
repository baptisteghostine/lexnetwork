import { cookies } from "next/headers";
import Link from "next/link";
import { and, asc, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { LogOut } from "lucide-react";

import { Brand } from "@/components/brand";
import { CommandPalette, SearchTrigger } from "@/components/command-palette";
import { GlobalHotkeys } from "@/components/global-hotkeys";
import { MobileShell } from "@/components/mobile-shell";
import { QuickAdd } from "@/components/quick-add";
import { ShortcutOverlay } from "@/components/shortcut-overlay";
import { ShortcutsButton } from "@/components/shortcuts-button";
import { SidebarNav } from "@/components/sidebar-nav";
import { ThemeToggle } from "@/components/theme-toggle";
import { TimezoneAdopter } from "@/components/timezone-adopter";
import { TimezoneProvider } from "@/components/timezone-context";
import { Button } from "@/components/ui/button";
import { db } from "@/db/client";
import { contacts, duplicateCandidates, reminders, views } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { getSetting, ownerTimezone } from "@/lib/settings";
import { reminderIsForToday } from "@/server/today-data";
import { now as currentTime } from "@/lib/time";
import { logoutAction } from "@/server/auth";
import { readHealthIssues } from "@/server/health";

export const dynamic = "force-dynamic";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireAuth();
  const now = currentTime();
  const dueContactCount =
    db
      .select({ n: sql<number>`count(*)` })
      .from(contacts)
      .where(
        and(
          isNull(contacts.archivedAt),
          isNotNull(contacts.cadenceDays),
          isNotNull(contacts.nextTouchAt),
          lte(contacts.nextTouchAt, now)
        )
      )
      .get()?.n ?? 0;
  const dueReminderCount =
    db
      .select({ n: sql<number>`count(*)` })
      .from(reminders)
      .where(
        and(
          isNull(reminders.rrule),
          isNull(reminders.completedAt),
          reminderIsForToday(now, ownerTimezone())
        )
      )
      .get()?.n ?? 0;
  const dueCount = dueContactCount + dueReminderCount;
  const duplicateCount =
    db
      .select({ n: sql<number>`count(*)` })
      .from(duplicateCandidates)
      .where(eq(duplicateCandidates.status, "open"))
      .get()?.n ?? 0;
  const pinnedViews = db
    .select({ id: views.id, name: views.name })
    .from(views)
    .where(eq(views.pinned, true))
    .orderBy(asc(views.sortOrder), asc(views.name))
    .all();
  const initialDark =
    (await cookies()).get("rolo-theme")?.value === "dark";
  // SPEC §13: a failed backup, a dead integration, or a failing sync or
  // email job shows a banner — neither data safety nor capture is allowed
  // to fail silently (widened 2026-09-19; see lib/health.ts).
  const healthIssues = readHealthIssues();
  const timezoneChosen = getSetting<string>("timezone") !== undefined;

  // One nav, two frames: the fixed desktop sidebar, and the same content
  // inside the phone drawer (SPEC §12 responsive note).
  const navContent = (
    <>
      <SearchTrigger variant="row" />
      <QuickAdd />
      <SidebarNav
        dueCount={dueCount}
        duplicateCount={duplicateCount}
        views={pinnedViews}
      />
      <div className="flex items-center gap-1 border-t border-border p-2">
        <form action={logoutAction} className="flex-1">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-muted-foreground"
          >
            <LogOut />
            Log out
          </Button>
        </form>
        <ShortcutsButton />
        <ThemeToggle initialDark={initialDark} />
      </div>
    </>
  );

  return (
    <TimezoneProvider timezone={ownerTimezone()}>
    <div className="flex min-h-screen">
      <aside className="hidden w-52 shrink-0 flex-col border-r border-border bg-sidebar md:sticky md:top-0 md:flex md:h-screen">
        <div className="px-4 pb-3 pt-4">
          <Link href="/today" aria-label="Rolo — Today">
            <Brand />
          </Link>
        </div>
        {navContent}
      </aside>
      <main className="min-w-0 flex-1">
        <MobileShell>{navContent}</MobileShell>
        {healthIssues.map((issue) => (
          <div
            key={issue.id}
            className="border-b border-red-200 bg-red-50 px-5 py-1.5 text-xs text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
          >
            {issue.message}{" "}
            <Link href={issue.href} className="underline">
              Open settings.
            </Link>
          </div>
        ))}
        {children}
      </main>
      {timezoneChosen ? null : <TimezoneAdopter />}
      <CommandPalette />
      <GlobalHotkeys />
      <ShortcutOverlay />
    </div>
    </TimezoneProvider>
  );
}

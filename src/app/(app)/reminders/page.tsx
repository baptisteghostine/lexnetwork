import { ReminderForm } from "@/components/reminder-form";
import { RemindersList } from "@/components/reminders-list";
import { requireAuth } from "@/lib/auth";
import { now as currentTime } from "@/lib/time";
import { listReminders } from "@/server/reminders";
import { PageHeader, SectionTitle } from "@/components/page-header";

export const dynamic = "force-dynamic";

export default async function RemindersPage() {
  // Pages guard themselves — see contacts/page.tsx for why.
  await requireAuth();
  const now = currentTime();
  const { due, upcoming, recurring } = await listReminders(now);

  return (
    <div>
      <PageHeader
        title="Reminders"
        meta={`${due.length} due · ${upcoming.length} upcoming`}
        description="One dated thing to do, or one that repeats. Each shows up on Today the day it is due."
      />
      <div className="mx-auto w-full max-w-3xl space-y-7 px-5 py-5">
        <ReminderForm />
        <section className="space-y-2">
          <SectionTitle>Due</SectionTitle>
          <RemindersList rows={due} now={now} kind="due" />
        </section>
        <section className="space-y-2">
          <SectionTitle>Upcoming</SectionTitle>
          <RemindersList rows={upcoming} now={now} kind="upcoming" />
        </section>
        <section className="space-y-2">
          <SectionTitle>Repeating</SectionTitle>
          <RemindersList rows={recurring} now={now} kind="recurring" />
        </section>
      </div>
    </div>
  );
}

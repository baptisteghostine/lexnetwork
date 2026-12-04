import { DuplicatesQueue } from "@/components/duplicates-queue";
import { requireAuth } from "@/lib/auth";
import { readDuplicates } from "@/server/dedupe";
import { PageHeader } from "@/components/page-header";

export const dynamic = "force-dynamic";

export default async function DuplicatesPage() {
  // Pages guard themselves — see contacts/page.tsx for why.
  await requireAuth();
  const { queue, recentMerges } = await readDuplicates();
  return (
    <div>
      <PageHeader
        title="Duplicates"
        meta={queue.length > 0 ? `${queue.length} suggestion${queue.length === 1 ? "" : "s"}` : null}
        description="The same person twice? Merge the two into one. Every merge can be undone."
      />
      <DuplicatesQueue queue={queue} recentMerges={recentMerges} />
    </div>
  );
}

import { GroupManager } from "@/components/group-manager";
import { requireAuth } from "@/lib/auth";
import { listGroups } from "@/server/queries";
import { PageHeader } from "@/components/page-header";

export const dynamic = "force-dynamic";

export default async function GroupsPage() {
  // Pages guard themselves — see contacts/page.tsx for why.
  await requireAuth();
  const groups = listGroups();
  return (
    <div>
      <PageHeader
        title="Groups"
        meta={groups.length}
        description="Collections you file people into — a city, a team, a trip. One person can be in several, and groups can nest."
      />
      <GroupManager groups={groups} />
    </div>
  );
}

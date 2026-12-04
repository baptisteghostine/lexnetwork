import { TagManager } from "@/components/tag-manager";
import { requireAuth } from "@/lib/auth";
import { listTags } from "@/server/queries";
import { PageHeader } from "@/components/page-header";

export const dynamic = "force-dynamic";

export default async function TagsPage() {
  // Pages guard themselves — see contacts/page.tsx for why.
  await requireAuth();
  const tags = listTags();
  return (
    <div>
      <PageHeader
        title="Tags"
        meta={tags.length}
        description="Short labels for filtering your contacts: investor, founder, close friend."
      />
      <TagManager tags={tags} />
    </div>
  );
}

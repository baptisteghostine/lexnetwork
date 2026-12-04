import { ContactForm, EMPTY_CONTACT } from "@/components/contact-form";
import { requireAuth } from "@/lib/auth";
import { createContactAction } from "@/server/contacts";
import { listGroups, listTags } from "@/server/queries";
import { PageHeader } from "@/components/page-header";

export const dynamic = "force-dynamic";

export default async function NewContactPage() {
  // Pages guard themselves — see contacts/page.tsx for why.
  await requireAuth();
  const allTags = listTags();
  return (
    <div>
      <PageHeader title="New contact" />
      <ContactForm
        action={createContactAction}
        initial={EMPTY_CONTACT}
        allTags={allTags}
        allGroups={listGroups()}
        submitLabel="Create contact"
      />
    </div>
  );
}

import Link from "next/link";
import { Compass } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";

// A contact that was deleted, a link from an old email, a mistyped
// address: say so inside the app, with the way back.
export default function AppNotFound() {
  return (
    <div className="mx-auto w-full max-w-3xl px-5 py-16">
      <EmptyState
        icon={Compass}
        title="There is nothing at this address"
        action={
          <>
            <Button asChild size="sm">
              <Link href="/today">Go to Today</Link>
            </Button>
            <Button asChild size="sm" variant="outline">
              <Link href="/contacts">Open contacts</Link>
            </Button>
          </>
        }
      >
        The person or page this link pointed to may have been deleted or merged into another
        contact.
      </EmptyState>
    </div>
  );
}

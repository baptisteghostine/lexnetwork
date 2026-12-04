"use client";

import { Button } from "@/components/ui/button";

// Route-level error boundary: server-action and render failures show an
// inline recoverable state instead of Next's default error screen.
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="text-sm font-semibold">Something went wrong</p>
      <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
        Nothing was lost — what you had saved is still saved. Try again; if it keeps happening,
        reload the page.
      </p>
      {/* In production Next replaces the message with a generic one and a
          reference; show whichever there is, small, for whoever is asked. */}
      <p className="max-w-md break-words font-mono text-xs text-muted-foreground/80">
        {error.digest ? `Reference ${error.digest}` : error.message}
      </p>
      <div className="flex gap-2">
        <Button size="sm" onClick={reset}>
          Try again
        </Button>
        <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </div>
    </div>
  );
}

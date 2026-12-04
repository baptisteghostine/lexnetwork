"use client";

import { Keyboard } from "lucide-react";

import { Button } from "@/components/ui/button";

/** Opens the keyboard cheat sheet — the same one `?` opens. */
export function ShortcutsButton() {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label="Keyboard shortcuts"
      title="Keyboard shortcuts (?)"
      className="hidden size-7 p-0 text-muted-foreground md:inline-flex"
      onClick={() => window.dispatchEvent(new Event("rolo:shortcuts"))}
    >
      <Keyboard className="size-3.5" />
    </Button>
  );
}

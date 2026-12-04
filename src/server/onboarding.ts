import "server-only";

import { rawDb } from "@/db/client";
import { buildOnboarding, type Onboarding } from "@/lib/onboarding";
import { getSetting } from "@/lib/settings";

// Where a new account stands (SPEC §12a): five cheap existence checks,
// read only by the Today page.

export const ONBOARDING_DISMISSED_KEY = "onboarding.dismissed_at";

function exists(sql: string): boolean {
  return (rawDb.prepare(`SELECT EXISTS(${sql}) AS yes`).get() as { yes: number }).yes === 1;
}

export function getOnboarding(): Onboarding & { hasCadence: boolean } {
  const facts = {
    hasContacts: exists("SELECT 1 FROM contacts WHERE archived_at IS NULL"),
    hasCadence: exists("SELECT 1 FROM contacts WHERE archived_at IS NULL AND cadence_days IS NOT NULL"),
    hasOwnRecord:
      exists("SELECT 1 FROM interactions WHERE source = 'user'") || exists("SELECT 1 FROM notes"),
    hasGoogle: exists("SELECT 1 FROM integration_accounts WHERE provider = 'google' AND status = 'active'"),
    hasAgent: exists("SELECT 1 FROM agent_grants WHERE access_token_hash IS NOT NULL AND revoked_at IS NULL"),
  };
  const dismissedAt = getSetting<number>(ONBOARDING_DISMISSED_KEY) ?? null;
  return { ...buildOnboarding(facts, dismissedAt), hasCadence: facts.hasCadence };
}

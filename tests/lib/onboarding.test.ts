import { describe, expect, it } from "vitest";

import { buildOnboarding, type OnboardingFacts } from "@/lib/onboarding";

// SPEC §12a: the getting-started card on Today — which steps there are,
// which is next, and when the card goes away by itself.

const NEW: OnboardingFacts = { hasContacts: false, hasCadence: false, hasOwnRecord: false, hasGoogle: false, hasAgent: false };

describe("buildOnboarding", () => {
  it("a new account sees five steps, none done, starting with bringing people in", () => {
    const o = buildOnboarding(NEW, null);
    expect(o.show).toBe(true);
    expect(o.done).toBe(0);
    expect(o.steps.map((s) => s.id)).toEqual(["people", "rhythm", "record", "google", "agent"]);
    expect(o.steps.filter((s) => s.optional).map((s) => s.id)).toEqual(["google", "agent"]);
    expect(o.next?.id).toBe("people");
    // Every step says where to go and what the button is called.
    for (const s of o.steps) {
      expect(s.href.startsWith("/")).toBe(true);
      expect(s.cta.length).toBeGreaterThan(3);
      expect(s.body.length).toBeGreaterThan(20);
    }
  });

  it("the next step is the first essential one left, even when an optional one comes earlier undone", () => {
    expect(buildOnboarding({ ...NEW, hasContacts: true }, null).next?.id).toBe("rhythm");
    expect(buildOnboarding({ ...NEW, hasContacts: true, hasCadence: true, hasGoogle: false }, null).next?.id).toBe("record");
    // A step done out of order is ticked, and the earlier one is still next.
    const outOfOrder = buildOnboarding({ ...NEW, hasOwnRecord: true, hasAgent: true }, null);
    expect(outOfOrder.done).toBe(2);
    expect(outOfOrder.next?.id).toBe("people");
  });

  it("goes away by itself once the three essentials are done, optional steps or not", () => {
    const essentials = { ...NEW, hasContacts: true, hasCadence: true, hasOwnRecord: true };
    const o = buildOnboarding(essentials, null);
    expect(o.show).toBe(false);
    expect(o.done).toBe(3);
    // What is left is still named, for anything that wants to mention it.
    expect(o.next?.id).toBe("google");
    expect(buildOnboarding({ ...essentials, hasGoogle: true, hasAgent: true }, null)).toMatchObject({ show: false, done: 5, next: null });
  });

  it("stays hidden once the owner hides it, whatever is left to do", () => {
    expect(buildOnboarding(NEW, 1_700_000_000_000).show).toBe(false);
    expect(buildOnboarding({ ...NEW, hasContacts: true }, 1).show).toBe(false);
  });
});

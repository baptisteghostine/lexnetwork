// The getting-started checklist a new account sees on Today (SPEC §12a).
// Pure: which steps there are, which are done, and whether to show the
// card at all. The facts come from server/onboarding.ts.

export type OnboardingFacts = {
  /** At least one contact that is not archived. */
  hasContacts: boolean;
  /** Someone is on a keep-in-touch rhythm. */
  hasCadence: boolean;
  /** A catch-up logged by hand, or a note written. */
  hasOwnRecord: boolean;
  /** A Google account is connected and working. */
  hasGoogle: boolean;
  /** An AI assistant is connected through the connector. */
  hasAgent: boolean;
};

export type OnboardingStep = {
  id: "people" | "rhythm" | "record" | "google" | "agent";
  title: string;
  body: string;
  href: string;
  cta: string;
  done: boolean;
  /** Worth doing, but the product works without it. */
  optional: boolean;
};

export type Onboarding = {
  /** Show the card: not dismissed, and something essential is still to do. */
  show: boolean;
  steps: OnboardingStep[];
  done: number;
  /** The first step still to do, essential ones first. */
  next: OnboardingStep | null;
};

export function buildOnboarding(facts: OnboardingFacts, dismissedAt: number | null): Onboarding {
  const steps: OnboardingStep[] = [
    {
      id: "people",
      title: "Bring in the people you know",
      body: "Import a LinkedIn export, a Google or phone contacts file, or a spreadsheet — or add one person by hand.",
      href: "/imports",
      cta: "Import contacts",
      done: facts.hasContacts,
      optional: false,
    },
    {
      id: "rhythm",
      title: "Choose who to keep in touch with",
      body: "Pick the people who matter and how often — every month, every three months. Everyone else stays out of your way.",
      href: "/keep-in-touch",
      cta: "Set rhythms",
      done: facts.hasCadence,
      optional: false,
    },
    {
      id: "record",
      title: "Log a catch-up or write a note",
      body: "Open someone and jot down what you talked about. It restarts their clock and is there next time you speak.",
      href: "/contacts",
      cta: "Open contacts",
      done: facts.hasOwnRecord,
      optional: false,
    },
    {
      id: "google",
      title: "Connect your calendar and email",
      body: "Meetings and the emails you send are then logged for you. Only who, when and the subject line — never the text of a message.",
      href: "/settings?tab=integrations",
      cta: "Connect Google",
      done: facts.hasGoogle,
      optional: true,
    },
    {
      id: "agent",
      title: "Let an assistant keep it up to date",
      body: "Connect Claude and it can look people up, log what happened and draft messages for you to send.",
      href: "/settings?tab=connector",
      cta: "Connect Claude",
      done: facts.hasAgent,
      optional: true,
    },
  ];
  const essentialLeft = steps.filter((s) => !s.optional && !s.done);
  const next = essentialLeft[0] ?? steps.find((s) => !s.done) ?? null;
  return {
    show: dismissedAt === null && essentialLeft.length > 0,
    steps,
    done: steps.filter((s) => s.done).length,
    next,
  };
}

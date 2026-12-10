// A copy of Rolo run *for* someone by an operator (SPEC §19, fleet/):
// one container and one data folder per person, started with these
// variables. The person using it never sees a server, so what a
// self-hoster configures in Settings is given here instead, and what the
// owner decided not to offer to other people (2026-12-10: the LinkedIn
// browser extension, the in-app AI) is not shown.
//
// Everything is read from the environment each time, defaults to "not
// hosted", and changes nothing for a copy started without the variables.

/** The environment, or a stand-in for it. */
type Env = Record<string, string | undefined>;

const truthy = (v: string | undefined) => /^(1|true|yes|on)$/i.test((v ?? "").trim());

/** Is this copy run for its user by someone else? */
export function isHosted(env: Env = process.env): boolean {
  return truthy(env.ROLO_HOSTED);
}

/**
 * The Google client the operator registered for all their copies. With
 * it, "Connect Google" works with nothing for the user to set up; a
 * client pasted into Settings is not consulted.
 */
export function operatorGoogleCreds(
  env: Env = process.env
): { clientId: string; clientSecret: string } | null {
  const clientId = (env.GOOGLE_CLIENT_ID ?? "").trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET ?? "").trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/**
 * Where someone with an invitation gets a Rolo of their own (the sign-up
 * page, SPEC §19) — shown as a link under the sign-in form when set. Only
 * an https address is accepted: this is printed on the one page a
 * stranger can see.
 */
export function signupUrl(env: Env = process.env): string | null {
  const raw = (env.ROLO_SIGNUP_URL ?? "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

// Outbound-host allowlist (CLAUDE.md privacy invariant): every server-side
// HTTP call Rolo makes goes through this wrapper, and the wrapper refuses
// hosts that aren't part of an integration the owner can configure.
// Pulled forward from Phase 11 so the sync engines are born inside the
// guard rail rather than retrofitted into it. SMTP (nodemailer) is the one
// non-HTTP outbound channel and is owner-configured by definition.

const ALLOWED_HOSTS = new Set<string>([
  // Google OAuth + APIs (SPEC §9)
  "accounts.google.com",
  "oauth2.googleapis.com",
  "gmail.googleapis.com",
  "www.googleapis.com",
  // LinkedIn OAuth + Member Data Portability API (SPEC §9a)
  "www.linkedin.com",
  "api.linkedin.com",
  // AI providers (SPEC §11; Groq added by owner amendment 2026-08-20,
  // Gemini 2026-09-20, OpenAI 2026-09-26)
  "api.anthropic.com",
  "api.groq.com",
  "generativelanguage.googleapis.com",
  "api.openai.com",
  // Nominatim geocoding, off by default (SPEC decision #4)
  "nominatim.openstreetmap.org",
]);

export function isAllowedOutboundUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === "https:" && ALLOWED_HOSTS.has(parsed.hostname);
}

export class OutboundBlockedError extends Error {
  constructor(url: string) {
    super(
      `Outbound request blocked: ${url} is not on the integration allowlist.`
    );
    this.name = "OutboundBlockedError";
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

/** How long a request may take in all before it is abandoned. Model calls are the slow ones. */
export const OUTBOUND_TIMEOUT_MS = 120_000;

/** Header names that carry a credential. */
const CREDENTIAL_HEADER = /^(authorization|proxy-authorization|cookie|x-api-key|api-key|x-goog-api-key|x-li-.*|csrf-token)$/i;

/**
 * The only sanctioned way to make an outbound HTTP request. Redirects are
 * followed manually so EVERY hop is checked against the allowlist — with
 * the default `redirect: "follow"`, an allowed host answering 3xx would
 * send the request anywhere it liked, checked never.
 */
export async function outboundFetch(
  url: string,
  init?: RequestInit,
  opts?: {
    /**
     * Let the caller handle 3xx itself (still allowlist-checked, since
     * the caller re-enters this function for each hop). The LinkedIn
     * sync needs this to adopt `Set-Cookie` between hops, which this
     * wrapper deliberately does not do on anyone's behalf.
     */
    followRedirects?: boolean;
  }
): Promise<Response> {
  // No request waits for ever: a host that accepts the connection and
  // then says nothing used to hold a job — and the scheduler behind it —
  // until the process was restarted. The caller's own signal wins.
  const signal = init?.signal ?? AbortSignal.timeout(OUTBOUND_TIMEOUT_MS);
  if (opts?.followRedirects === false) {
    if (!isAllowedOutboundUrl(url)) throw new OutboundBlockedError(url);
    return fetch(url, { ...init, signal, redirect: "manual" });
  }
  let current = url;
  let method = init?.method?.toUpperCase() ?? "GET";
  let body = init?.body;
  let headers = init?.headers;

  for (let hop = 0; ; hop++) {
    if (!isAllowedOutboundUrl(current)) throw new OutboundBlockedError(current);
    const res = await fetch(current, {
      ...init,
      method,
      body,
      headers,
      signal,
      redirect: "manual",
    });
    if (!REDIRECT_STATUSES.has(res.status)) return res;
    if (hop >= MAX_REDIRECTS) return res;
    const location = res.headers.get("location");
    if (!location) return res;
    const next = new URL(location, current);
    const crossOrigin = next.origin !== new URL(current).origin;
    // A 307/308 replays the request as it was — body included. To another
    // origin that would hand a prompt (contact names, notes) to a host the
    // request was never meant for, allowlisted or not. Such a redirect is
    // not followed: the caller gets the 3xx and treats it as a failure.
    const replaysBody = body !== undefined && body !== null && (res.status === 307 || res.status === 308);
    if (crossOrigin && replaysBody) return res;
    current = next.toString();
    // 303 (and historical 301/302 practice) turns the replay into a GET;
    // credentials and bodies never travel to a different origin.
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
      method = "GET";
      body = undefined;
    }
    if (crossOrigin && headers) {
      // Keys travel under several names (Anthropic: x-api-key; Google:
      // x-goog-api-key); none of them follows a request to another origin.
      const clean = new Headers(headers);
      for (const name of [...clean.keys()]) {
        if (CREDENTIAL_HEADER.test(name)) clean.delete(name);
      }
      headers = clean;
    }
  }
}

// What a route handler checks about a request before it reads the body
// (SPEC §13 hardening). Server actions get this from Next — an Origin
// check against the host. Route handlers get nothing, and the session
// cookie is SameSite=Lax, which stops another *site* but not another
// origin on the same site (a sibling subdomain), and not a browser that
// predates it. Pure: takes the request's headers, decides.

/**
 * True when a browser says this request was started by another origin.
 * `Sec-Fetch-Site` is sent by every current browser and cannot be set by
 * page script; where it is missing, a present `Origin` must name the host
 * the request came to. A request with neither is not from a browser page
 * (a script, the test client) and carries no ambient cookie of its own.
 */
export function isCrossSiteRequest(headers: Headers): boolean {
  const site = headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = headers.get("origin");
  if (!origin) return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return true; // "null", or not an origin at all
  }
  const hosts = [headers.get("x-forwarded-host"), headers.get("host")]
    .flatMap((h) => (h ? h.split(",") : []))
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return !hosts.includes(originHost.toLowerCase());
}

/**
 * Whether the declared body is over `maxBytes`. Checked before the body
 * is buffered: `formData()` and `json()` read all of it first. A request
 * that does not declare a length is let through to the handler's own
 * check — a proxy in front should cap those (DEPLOY.md).
 */
export function declaresOversizeBody(headers: Headers, maxBytes: number): boolean {
  const declared = Number(headers.get("content-length"));
  return Number.isFinite(declared) && declared > maxBytes;
}

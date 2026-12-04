import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Stateless session token: base64url(payload JSON) + "." + base64url(HMAC-SHA256).
// Payload: an expiry, and the session generation it was issued under. The
// generation is one number in settings; raising it — on a password change
// or "log out everywhere" — ends every session issued before, which a
// stateless token otherwise cannot do. A token from before generations
// existed counts as generation 0.

export const SESSION_COOKIE = "rolo_session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export function createSessionToken(
  secret: string,
  now: number = Date.now(),
  generation = 0
): string {
  const payload = Buffer.from(
    JSON.stringify({ exp: now + SESSION_TTL_MS, gen: generation })
  ).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

export function verifySessionToken(
  token: string,
  secret: string,
  now: number = Date.now(),
  generation = 0
): boolean {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  const expected = sign(payload, secret);
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString()
    ) as { exp?: unknown; gen?: unknown };
    const issuedUnder = typeof parsed.gen === "number" ? parsed.gen : 0;
    return typeof parsed.exp === "number" && parsed.exp > now && issuedUnder === generation;
  } catch {
    return false;
  }
}

export function generateSecret(): string {
  return randomBytes(32).toString("base64url");
}

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

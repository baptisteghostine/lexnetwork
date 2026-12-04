import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

// scrypt parameters: N=16384, r=8, p=1 (Node defaults), 32-byte key.
// Stored format: scrypt$<salt b64>$<hash b64>

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password.normalize("NFKC"), salt, 32);
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const salt = Buffer.from(parts[1], "base64");
  const expected = Buffer.from(parts[2], "base64");
  const actual = scryptSync(password.normalize("NFKC"), salt, expected.length);
  return timingSafeEqual(actual, expected);
}

/**
 * Whether the code typed on the first-run form is the one the server was
 * started with (`ROLO_SETUP_TOKEN`). No code configured means none is
 * asked for — the self-hosted default, where whoever can reach the
 * address owns the box. Compared in constant time.
 */
export function setupCodeMatches(given: string, expected: string | undefined): boolean {
  const want = (expected ?? "").trim();
  if (!want) return true;
  const a = createHash("sha256").update(given.trim()).digest();
  const b = createHash("sha256").update(want).digest();
  return timingSafeEqual(a, b);
}

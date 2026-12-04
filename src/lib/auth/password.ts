import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

// Passwords are stored as scrypt hashes:
//   scrypt$N=65536,r=8,p=2$<salt b64>$<hash b64>
// The cost is written into the hash, so it can be raised later without
// locking anyone out: a hash made at a lower cost still verifies, and is
// replaced with one at the current cost the next time its owner signs in
// (`needsRehash`). Hashes from before the cost was recorded have three
// parts and were made at Node's defaults (N=16384, r=8, p=1) — a quarter
// of what is recommended today, which matters once the database may be
// one of many on a host that is worth attacking.

type Cost = { N: number; r: number; p: number };

/** Current cost: 64 MB and two passes per guess (OWASP's scrypt guidance). */
export const SCRYPT_COST: Cost = { N: 65536, r: 8, p: 2 };
const LEGACY_COST: Cost = { N: 16384, r: 8, p: 1 };
const KEY_BYTES = 32;
const SEP = "$";

function derive(password: string, salt: Buffer, cost: Cost, bytes: number): Buffer {
  return scryptSync(password.normalize("NFKC"), salt, bytes, {
    N: cost.N,
    r: cost.r,
    p: cost.p,
    // 128 · N · r bytes are needed; Node's default ceiling (32 MB) is below the current cost.
    maxmem: 256 * cost.N * cost.r,
  });
}

export function hashPassword(password: string, cost: Cost = SCRYPT_COST): string {
  const salt = randomBytes(16);
  const hash = derive(password, salt, cost, KEY_BYTES);
  return ["scrypt", `N=${cost.N},r=${cost.r},p=${cost.p}`, salt.toString("base64"), hash.toString("base64")].join(SEP);
}

function parseStored(stored: string): { cost: Cost; salt: Buffer; expected: Buffer } | null {
  const parts = stored.split(SEP);
  if (parts[0] !== "scrypt") return null;
  if (parts.length === 3) {
    return { cost: LEGACY_COST, salt: Buffer.from(parts[1], "base64"), expected: Buffer.from(parts[2], "base64") };
  }
  if (parts.length !== 4) return null;
  const m = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(parts[1]);
  if (!m) return null;
  const cost = { N: Number(m[1]), r: Number(m[2]), p: Number(m[3]) };
  // A stored hash is trusted data, but not blindly: a cost nobody would
  // have chosen is refused rather than run (it could ask for gigabytes).
  const powerOfTwo = cost.N > 1 && (cost.N & (cost.N - 1)) === 0;
  if (!powerOfTwo || cost.N > 2 ** 20 || cost.r < 1 || cost.r > 32 || cost.p < 1 || cost.p > 16) return null;
  return { cost, salt: Buffer.from(parts[2], "base64"), expected: Buffer.from(parts[3], "base64") };
}

export function verifyPassword(password: string, stored: string): boolean {
  const parsed = parseStored(stored);
  if (!parsed || parsed.expected.length === 0) return false;
  const actual = derive(password, parsed.salt, parsed.cost, parsed.expected.length);
  return timingSafeEqual(actual, parsed.expected);
}

/** Was this hash made at a lower cost than today's? Then it is replaced at the next successful sign-in. */
export function needsRehash(stored: string): boolean {
  const parsed = parseStored(stored);
  if (!parsed) return false;
  const { N, r, p } = parsed.cost;
  return N < SCRYPT_COST.N || r < SCRYPT_COST.r || p < SCRYPT_COST.p;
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

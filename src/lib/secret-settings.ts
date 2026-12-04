import { getSessionSecret } from "@/lib/auth/secret";
import { decryptToken, encryptToken } from "@/lib/crypto";
import { getSetting, setSetting } from "@/lib/settings";

// Settings that are keys to something — an OAuth client secret, the mail
// server's password. They used to sit in the settings table as typed:
// readable in the database file, in every nightly backup of it, and by
// anyone handed a copy. They are now sealed with the same box as the
// Google tokens (lib/crypto, keyed by secret.key, which is not in the
// database). A value saved before this is read as it is and sealed the
// next time it is read.

type Sealed = { sealed: string };

const isSealed = (v: unknown): v is Sealed =>
  typeof v === "object" && v !== null && typeof (v as Sealed).sealed === "string";

/** Seal a value for storing inside a settings object. */
export function sealValue(plain: string): Sealed {
  return { sealed: encryptToken(plain, getSessionSecret()) };
}

/** What a stored value holds: sealed, or the plain string of an older save. Null when there is none or it cannot be opened. */
export function openValue(stored: unknown): string | null {
  if (typeof stored === "string") return stored || null;
  if (isSealed(stored)) return decryptToken(stored.sealed, getSessionSecret()) || null;
  return null;
}

export function getSecretSetting(key: string): string | null {
  const stored = getSetting<unknown>(key);
  const plain = openValue(stored);
  // Found as plain text from before: seal it now.
  if (plain !== null && typeof stored === "string") setSetting(key, sealValue(plain));
  return plain;
}

export function setSecretSetting(key: string, value: string | null): void {
  setSetting(key, value ? sealValue(value) : null);
}

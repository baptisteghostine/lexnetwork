import { getSetting, setSetting } from "@/lib/settings";
import {
  checkLogin,
  formatWait,
  lockoutMs,
  LOGIN_THROTTLE_KEY,
  NO_FAILURES,
  parseThrottleState,
  recordFailure,
  type LoginThrottleState,
} from "./login-throttle";
import { hashPassword, needsRehash, verifyPassword } from "./password";

// The one place a typed password is checked (SPEC Decisions §6, §14).
// Two doors use it — the login form and the connector's consent screen —
// and they must share one failure count: a guesser locked out of the login
// must not find a second, unthrottled way to test the same password.
//
// No next/headers here, so the scheduler, scripts and tests can import it.

const PASSWORD_HASH_KEY = "auth.password_hash";

export function getPasswordHash(): string | undefined {
  return getSetting<string>(PASSWORD_HASH_KEY);
}

// Read from the database on every attempt, never cached: the state has to
// survive a restart, and `npm run reset-password` clears it from another
// process while the server is up.
export function getLoginThrottle(): LoginThrottleState {
  return parseThrottleState(getSetting<unknown>(LOGIN_THROTTLE_KEY));
}

export function setLoginThrottle(state: LoginThrottleState): void {
  setSetting(LOGIN_THROTTLE_KEY, state);
}

const SESSION_GENERATION_KEY = "auth.session_generation";

/** The generation sessions are issued under and checked against (lib/auth/session.ts). */
export function getSessionGeneration(): number {
  const stored = getSetting<number>(SESSION_GENERATION_KEY);
  return typeof stored === "number" && Number.isInteger(stored) && stored >= 0 ? stored : 0;
}

/** End every session there is: whoever holds a cookie has to sign in again. */
export function revokeAllSessions(): void {
  setSetting(SESSION_GENERATION_KEY, getSessionGeneration() + 1);
}

/**
 * A new password starts with a clean slate: any login lockout is lifted,
 * and — when it replaces an old one — every session that password opened
 * is ended. A copied cookie must not outlive the password it came from.
 */
export function setPasswordHash(hash: string): void {
  const replacing = getPasswordHash() !== undefined;
  setSetting(PASSWORD_HASH_KEY, hash);
  setLoginThrottle(NO_FAILURES);
  if (replacing) revokeAllSessions();
}

export type PasswordAttempt =
  | { ok: true }
  | { ok: false; error: string; reason: "no_password" | "locked" | "wrong" };

/**
 * Check a typed password against the stored hash, under the throttle.
 * From reading the state to writing it back there is no `await`, and
 * better-sqlite3 is synchronous, so concurrent submissions cannot
 * interleave and slip extra guesses past the count.
 */
export function attemptPassword(password: string, now = Date.now()): PasswordAttempt {
  const hash = getPasswordHash();
  if (!hash) {
    return { ok: false, reason: "no_password", error: "Rolo has no password yet — finish setup first." };
  }
  const throttle = getLoginThrottle();
  const gate = checkLogin(throttle, now);
  if (!gate.allowed) {
    // Refused before the password is looked at: a guess made during a
    // lockout learns nothing, and neither counts nor extends the wait.
    return {
      ok: false,
      reason: "locked",
      error: `Too many wrong passwords. Try again in ${formatWait(gate.retryAfterMs)}.`,
    };
  }
  if (!verifyPassword(password, hash)) {
    const next = recordFailure(throttle, now);
    setLoginThrottle(next);
    const lockout = lockoutMs(next.failures);
    return {
      ok: false,
      reason: "wrong",
      error:
        lockout > 0
          ? `Wrong password. Too many failed attempts — try again in ${formatWait(lockout)}.`
          : "Wrong password.",
    };
  }
  if (throttle.failures > 0) setLoginThrottle(NO_FAILURES);
  // The right password, and a hash made at an older, lower cost: store
  // it again at today's. Same password, so no session is ended.
  if (needsRehash(hash)) setSetting(PASSWORD_HASH_KEY, hashPassword(password));
  return { ok: true };
}

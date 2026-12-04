// Usage: npm run reset-password -- <new-password>
// Resets the single-user password directly in the SQLite settings table,
// lifts any failed-login lockout, and ends every existing session — a
// password is usually reset because someone else may know the old one.
import { setPasswordHash } from "../src/lib/auth/password-gate";
import { hashPassword } from "../src/lib/auth/password";

const password = process.argv[2];
if (!password || password.length < 8) {
  console.error("Usage: npm run reset-password -- <new-password>  (min 8 chars)");
  process.exit(1);
}

setPasswordHash(hashPassword(password));
console.log(
  "Password reset, login lockout cleared, and every existing session signed out."
);

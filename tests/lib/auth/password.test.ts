import { scryptSync } from "node:crypto";

import { describe, expect, it } from "vitest";

import { hashPassword, needsRehash, SCRYPT_COST, verifyPassword } from "@/lib/auth/password";

describe("password hashing", () => {
  it("verifies the correct password", () => {
    const hash = hashPassword("correct horse battery staple");
    expect(verifyPassword("correct horse battery staple", hash)).toBe(true);
  });

  it("rejects a wrong password", () => {
    const hash = hashPassword("correct horse battery staple");
    expect(verifyPassword("wrong horse", hash)).toBe(false);
  });

  it("produces unique salts", () => {
    expect(hashPassword("same")).not.toBe(hashPassword("same"));
  });

  it("rejects malformed stored hashes", () => {
    expect(verifyPassword("anything", "not-a-hash")).toBe(false);
    expect(verifyPassword("anything", "bcrypt$a$b")).toBe(false);
  });

  it("treats unicode normalization forms as the same password", () => {
    // "é" as precomposed vs combining sequence
    const hash = hashPassword("café");
    expect(verifyPassword("café", hash)).toBe(true);
  });
});

// Pre-launch audit, S14.
describe("the cost of a guess", () => {
  const legacy = (password: string) => {
    // What every existing installation holds: three parts, Node's default cost.
    const salt = Buffer.from("0123456789abcdef");
    const hash = scryptSync(password.normalize("NFKC"), salt, 32);
    return ["scrypt", salt.toString("base64"), hash.toString("base64")].join("$");
  };

  it("is written into the hash, at today's cost", () => {
    const hash = hashPassword("correct horse battery staple");
    expect(hash.split("$")[1]).toBe(`N=${SCRYPT_COST.N},r=${SCRYPT_COST.r},p=${SCRYPT_COST.p}`);
    expect(SCRYPT_COST.N).toBeGreaterThanOrEqual(65536);
    expect(needsRehash(hash)).toBe(false);
  });

  it("a hash from before still opens the door, and is marked for replacing", () => {
    const old = legacy("correct horse battery staple");
    expect(verifyPassword("correct horse battery staple", old)).toBe(true);
    expect(verifyPassword("wrong", old)).toBe(false);
    expect(needsRehash(old)).toBe(true);
    expect(needsRehash(hashPassword("x", { N: 16384, r: 8, p: 1 }))).toBe(true);
  });

  it("a stored cost nobody would have chosen is refused, not run", () => {
    expect(verifyPassword("x", "scrypt$N=1073741824,r=8,p=1$c2FsdA==$aGFzaA==")).toBe(false);
    expect(verifyPassword("x", "scrypt$N=1000,r=8,p=1$c2FsdA==$aGFzaA==")).toBe(false); // not a power of two
    expect(verifyPassword("x", "scrypt$N=65536,r=8$c2FsdA==$aGFzaA==")).toBe(false);
    expect(verifyPassword("x", "scrypt$N=65536,r=8,p=2$c2FsdA==$")).toBe(false);
  });
});

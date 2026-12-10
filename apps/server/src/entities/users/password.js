'use strict';

// Password hashing for the `user` credential table (docs/architecture/server-auth-design.md §3, T-AUTH-01).
// Pure node:crypto scrypt — no new dependency, mirroring apps/server/src/settings/secrets.js's
// derivation style. Salted per-password so two hashes of the same password never match.
//
// Stored format:  scrypt$<cost>$<saltB64>$<hashB64>
//
// Neither the plaintext nor the derived hash is ever logged, echoed, or returned to a caller.

const crypto = require('node:crypto');

const COST = 16384; // scrypt N — ~16MB working set, well under node's default maxmem.
const KEYLEN = 32;
const SALT_BYTES = 16;

function derive(plain, salt, cost) {
  return crypto.scryptSync(String(plain), salt, KEYLEN, { N: cost });
}

// hash(plain) -> 'scrypt$<cost>$<saltB64>$<hashB64>' with a fresh random salt each call.
function hash(plain) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const derived = derive(plain, salt, COST);
  return `scrypt$${COST}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

// verify(plain, stored) -> boolean, constant-time on the raw hashes. Runs a full scrypt even
// when `stored` is missing/malformed (against a dummy salt) so a bad/absent row is not
// distinguishable by timing from a wrong password — the login handler relies on this to keep
// unknown-email and wrong-password indistinguishable (contract §2, docs/architecture/server-auth-design.md §4).
function verify(plain, stored) {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 4 || parts[0] !== 'scrypt') {
    derive(plain, Buffer.from('goal-agents/user/dummy-salt'), COST); // burn equivalent work
    return false;
  }
  const cost = Number(parts[1]);
  const salt = Buffer.from(parts[2], 'base64');
  const expected = Buffer.from(parts[3], 'base64');
  const derived = derive(plain, salt, Number.isFinite(cost) && cost > 0 ? cost : COST);
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

module.exports = { hash, verify };

'use strict';

// What a new password for a login must satisfy. Kept simple and explainable: length is what matters most, plus a refusal of the
// passwords everybody tries first and of anything built from the person's own email.

const MIN_LENGTH = 10;
const COMMON = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'passw0rd123', 'qwerty123', 'qwertyuiop', 'qwerty12345',
  '1234567890', '12345678910', '0123456789', '1111111111', '0000000000', 'abcdefghij', 'abc1234567', 'iloveyou12', 'letmein123',
  'welcome123', 'welcome1234', 'admin12345', 'administrator', 'changeme123', 'ekobharat1', 'ekobharat123', 'eko@123456', 'tara123456',
  'india12345', 'india@12345', 'sbikiosk123', 'sbi@123456', 'test123456', 'test@12345',
]);

// -> null when it is fine, otherwise a plain sentence saying what to fix
function check(pw, { email = '' } = {}) {
  const p = String(pw || '');
  if (p.length < MIN_LENGTH) return `must be at least ${MIN_LENGTH} characters`;
  if (/^(.)\1+$/.test(p)) return 'must not be one character repeated';
  if (COMMON.has(p.toLowerCase())) return 'is too common — choose something less guessable';
  const local = String(email).split('@')[0].toLowerCase();
  if (local.length >= 4 && p.toLowerCase().includes(local)) return 'must not contain the email name';
  return null;
}

module.exports = { MIN_LENGTH, check };

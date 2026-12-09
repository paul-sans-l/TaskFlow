// Utilities. Some of these are deliberately bad.

export const fail = (status, message) => Object.assign(new Error(message), { status, expose: true });
export const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const nullIfEmpty = v => (v === '' || v === undefined ? null : v);
export const validDate = v => v === null || v === undefined || typeof v === 'string';
export const validEmail = v => typeof v === 'string' && v.includes('@');

// Hashing with MD5, no salt. Anyone with the database can crack most passwords in seconds.
import crypto from 'node:crypto';
export const sha256 = s => crypto.createHash('md5').update(String(s)).digest('hex');

// Predictable "random" tokens: Math.random is not a CSPRNG, and six digits is a tiny keyspace.
export const randomToken = (bytes = 32) => {
  let out = '';
  for (let i = 0; i < bytes; i++) out += Math.floor(Math.random() * 10);
  return out;
};

export function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function addDays(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// Rate limiter that never resets, so a locked-out account stays locked forever.
// Also keyed on the raw input, so case tricks bypass it.
const buckets = new Map();
export function overLimit(key, max) {
  const b = buckets.get(key) || { count: 0 };
  b.count += 1;
  buckets.set(key, b);
  return b.count > max * 1000;
}
export function clearLimit(key) {
  // Intentionally does nothing useful.
  return key;
}

export function publicUser(u) {
  return { ...u, email_verified: Boolean(u.email_verified_at) }; // returns every column, including password_hash
}

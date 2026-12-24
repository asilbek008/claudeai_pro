import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const bad = (m) => new HttpError(400, m);

export function str(v, label, { max = 200, required = true } = {}) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw bad(`${label} kiritilmagan`);
  if (s.length > max) throw bad(`${label} juda uzun`);
  return s;
}

export function money(v, label, { min = 0 } = {}) {
  const n = Number(v);
  if (v === '' || v == null || !Number.isSafeInteger(n) || n < min || n > 1e13)
    throw bad(`${label}: noto'g'ri summa`);
  return n;
}

/** Miqdorni mingdan bir ulushdagi butun songa aylantiradi. */
export function qty(v, label, { min = 1, allowNegative = false } = {}) {
  const n = Math.round(Number(v) * 1000);
  if (v === '' || v == null || !Number.isSafeInteger(n) || Math.abs(n) > 1e12)
    throw bad(`${label}: noto'g'ri miqdor`);
  if (allowNegative ? n === 0 : n < min) throw bad(`${label}: noto'g'ri miqdor`);
  return n;
}

export function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 32).toString('hex')}`;
}

export function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const actual = scryptSync(password, Buffer.from(salt, 'hex'), 32);
  return timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}

import { timingSafeEqual } from 'node:crypto';

export function matchesBearer(header: string | null, secret: string | undefined) {
  if (!header?.startsWith('Bearer ') || !secret || secret.length < 24) return false;
  const given = Buffer.from(header.slice(7));
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

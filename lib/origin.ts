export function browserOrigin(headers: Headers, fallback: URL) {
  const host = headers.get('host') ?? fallback.host;
  const protocol = headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || fallback.protocol.slice(0, -1);
  if (!/^[a-z0-9.:[\]-]+$/i.test(host) || (protocol !== 'http' && protocol !== 'https')) return fallback.origin;
  try { return new URL(`${protocol}://${host}`).origin; } catch { return fallback.origin; }
}

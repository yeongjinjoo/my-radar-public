// Web Push without a payload: the push only wakes the service worker, which then fetches the briefing
// from /api/inbox/latest with the user's cookie. No message encryption library is needed.
import crypto from 'node:crypto';
const b64u = value => Buffer.from(value).toString('base64url');
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;
// The server POSTs to this URL, so only real push services are accepted.
export const isPushEndpoint = value => { try { const url = new URL(value); return url.protocol === 'https:' && PUSH_HOSTS.test(url.hostname); } catch { return false; } };
export function vapidKeys(store) {
  const saved = store.get('vapid');
  if (saved) return JSON.parse(saved);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const keys = { publicKey: b64u(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])), privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }) };
  store.set('vapid', JSON.stringify(keys));
  return keys;
}
export function vapidHeader(endpoint, keys, subject = process.env.VAPID_SUBJECT || 'mailto:admin@localhost', now = Date.now()) {
  const part = value => b64u(JSON.stringify(value));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const signature = crypto.sign('sha256', Buffer.from(unsigned), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64u(signature)}, k=${keys.publicKey}`;
}
export async function sendPush(endpoint, keys) {
  const res = await fetch(endpoint, { method: 'POST', headers: { TTL: '86400', Urgency: 'normal', Authorization: vapidHeader(endpoint, keys) }, signal: AbortSignal.timeout(10000) });
  return res.status;
}

import { lookup } from 'node:dns/promises';
import net from 'node:net';
const UA = 'Mozilla/5.0 (compatible; MyRadar/0.2; +personal information assistant)';
const PRIVATE = [/^127\./, /^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^169\.254\./, /^0\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^::1?$/, /^f[cd]/i, /^fe80/i, /^::ffff:/i];
// User-supplied URLs (custom feeds) must not reach the server's own network.
export async function assertPublicUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('http(s) 주소만 사용할 수 있어요.');
  const addresses = net.isIP(url.hostname) ? [{ address: url.hostname }] : await lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some(a => PRIVATE.some(re => re.test(a.address)))) throw new Error('내부 네트워크 주소는 사용할 수 없어요.');
  return url;
}
// ponytail: DNS is checked before each hop, not pinned for the connection; pin the IP if feeds become a target.
export async function fetchText(value, { headers = {}, untrusted = false } = {}) {
  let url = value;
  for (let hop = 0; hop < 4; hop++) {
    if (untrusted) await assertPublicUrl(url);
    const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, redirect: untrusted ? 'manual' : 'follow', signal: AbortSignal.timeout(12000) });
    if (untrusted && res.status >= 300 && res.status < 400 && res.headers.get('location')) { url = new URL(res.headers.get('location'), url).href; continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (Number(res.headers.get('content-length')) > 5e6) throw new Error('응답이 너무 커요.');
    return await res.text();
  }
  throw new Error('리디렉션이 너무 많아요.');
}
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const decode = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e.toLowerCase()] ?? m);
// Raw tags are always markup; after decoding, only real HTML tag names are (escaped HTML in feeds), so "a &lt;b&gt;" text in abstracts survives.
const HTML_TAG = /<\/?(?:a|b|i|u|p|br|hr|em|strong|span|div|img|ul|ol|li|h[1-6]|figure|figcaption|blockquote|code|pre|table|thead|tbody|tr|td|th|font|small|sup|sub|section|article|iframe|video|picture|source)\b[^>]*>/gi;
export const stripHtml = s => decode(String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ')).replace(HTML_TAG, ' ').replace(/\s+/g, ' ').trim();
export const tag = (xml, name) => (xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`)) || [])[1] || '';
export const blocks = (xml, name) => [...xml.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'g'))].map(m => m[1]);
export const attr = (xml, name, key) => (xml.match(new RegExp(`<${name}\\s[^>]*${key}="([^"]*)"`)) || [])[1] || '';
export function isoDate(value) {
  if (!value) return '';
  // 20261014 (Naver blog) and 26-10-14 (WorkNet) are Korean dates without a time.
  const ymd = String(value).trim().match(/^(\d{4}|\d{2})-?(\d{2})-?(\d{2})$/);
  const time = Date.parse(ymd ? `${ymd[1].length === 2 ? '20' + ymd[1] : ymd[1]}-${ymd[2]}-${ymd[3]}T00:00:00+09:00` : value);
  return Number.isFinite(time) ? new Date(time).toISOString() : '';
}

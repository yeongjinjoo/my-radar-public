import http from 'node:http';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { nextDelivery, SOURCES } from './dist/assistants.mjs';
import { openStore } from './server/store.mjs';
import { deliver, startScheduler } from './server/deliver.mjs';
import { interpret, cleanRequest, dailyBudget } from './server/requests.mjs';
import { vapidKeys, sendPush, isPushEndpoint } from './server/push.mjs';
import { sourceStatus } from './server/sources.mjs';

const root = fileURLToPath(new URL('./dist/', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const port = Number(process.env.PORT || 4173), host = process.env.HOST || '127.0.0.1';
const store = openStore(process.env.DATA_DIR || fileURLToPath(new URL('./data/', import.meta.url)));
const keys = vapidKeys(store);
const quietNow = () => { const hour = new Date(Date.now() + 9 * 3600000).getUTCHours(); return hour >= 22 || hour < 8; };
async function notify(userId, { test = false } = {}) {
  const settings = store.user(userId)?.settings || {};
  if (!test && (settings.push === false || settings.quiet !== false && quietNow())) return 0;
  let sent = 0;
  for (const endpoint of store.subs(userId)) {
    try { const status = await sendPush(endpoint, keys); if (status === 404 || status === 410) store.deleteSub(endpoint); else if (status < 300) sent++; } catch {}
  }
  return sent;
}
startScheduler(store, notify);
const interpretBudget = dailyBudget();

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
async function readJson(req) {
  // Requiring JSON also blocks cross-site form posts riding on the cookie.
  if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'JSON 요청만 받아요.');
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 65536) throw new HttpError(413, '요청이 너무 커요.'); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw new HttpError(400, 'JSON 형식이 올바르지 않아요.'); }
}
// Anonymous account: a random token in an HttpOnly cookie. Email sign-in can attach to the same user row later.
function authenticate(req, create) {
  const token = (req.headers.cookie || '').match(/(?:^|;\s*)mr_token=([\w-]+)/)?.[1];
  const user = store.userByToken(token);
  if (user || !create) return { user };
  const created = store.createUser();
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
  return { user: created.user, cookie: `mr_token=${created.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=34560000${secure ? '; Secure' : ''}` };
}
async function api(req, res, url) {
  const { pathname: p } = url, method = req.method;
  const { user, cookie } = authenticate(req, p === '/api/me' && method === 'GET');
  const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(cookie ? { 'Set-Cookie': cookie } : {}) }); res.end(JSON.stringify(body)); };
  if (!user) return send(401, { error: '앱을 다시 열어 주세요.' });
  if (p === '/api/me' && method === 'GET') return send(200, { id: user.id, settings: user.settings, sources: sourceStatus(), vapidPublicKey: keys.publicKey });
  if (p === '/api/me' && method === 'PUT') {
    const body = await readJson(req), settings = { push: body.settings?.push !== false, quiet: body.settings?.quiet !== false };
    store.saveSettings(user.id, settings); return send(200, { settings });
  }
  if (p === '/api/interpret' && method === 'POST') {
    const { prompt } = await readJson(req);
    // Over the daily cap the rule-based reading is returned, marked `limited` so the screen can say so.
    const limited = !!process.env.ANTHROPIC_API_KEY && !interpretBudget(user.id);
    const request = await interpret(prompt, limited ? { llm: null } : {}), status = sourceStatus();
    // A source whose key is not connected would only add "could not check" to every delivery, so it is not pre-selected.
    const ready = request.sources.filter(id => !SOURCES[id].key || status[SOURCES[id].key]);
    return send(200, { ...request, sources: ready.length ? ready : request.sources, ...(limited ? { limited } : {}) });
  }
  if (p === '/api/requests' && method === 'GET') return send(200, store.listRequests(user.id));
  if (p === '/api/requests' && method === 'POST') {
    if (store.listRequests(user.id).length >= 30) return send(400, { error: '비서는 30개까지 만들 수 있어요.' });
    const request = cleanRequest(await readJson(req));
    if (request.error) return send(400, request);
    request.id = crypto.randomUUID();
    store.saveRequest(user.id, request, nextDelivery(request));
    return send(201, store.getRequest(request.id, user.id));
  }
  const match = p.match(/^\/api\/requests\/([\w-]+)(\/run|\/feedback)?$/);
  if (match) {
    const existing = store.getRequest(match[1], user.id);
    if (!existing) return send(404, { error: '비서를 찾을 수 없어요.' });
    if (match[2] === '/feedback' && method === 'PUT') {
      const { key, value = null, source = '' } = await readJson(req);
      if (typeof key !== 'string' || !key || key.length > 2000 || ![null, 'up', 'down'].includes(value) || typeof source !== 'string') return send(400, { error: '평가를 저장하지 못했어요.' });
      store.saveFeedback(existing.id, key, value, source.slice(0, 200));
      return send(200, { ok: true });
    }
    if (match[2] === '/run' && method === 'POST') {
      // 30 seconds between manual runs of the same request. An edit since the last run makes it a new question.
      const last = store.lastManualAt(existing.id) || 0;
      if (Date.now() - last < 30000 && store.editedAt(existing.id) <= last) return send(429, { error: '방금 찾아봤어요. 30초 뒤에 다시 시도해 주세요.' });
      return send(200, await deliver(store, existing, -Date.now()));
    }
    if (!match[2] && method === 'PUT') {
      const request = cleanRequest(await readJson(req));
      if (request.error) return send(400, request);
      request.id = existing.id;
      store.saveRequest(user.id, request, nextDelivery(request));
      return send(200, store.getRequest(existing.id, user.id));
    }
    if (!match[2] && method === 'DELETE') { store.deleteRequest(existing.id, user.id); return send(200, { ok: true }); }
  }
  if (p === '/api/deliveries' && method === 'GET') return send(200, store.deliveries(user.id, 80));
  if (p === '/api/stats' && method === 'GET') return send(200, store.stats(user.id, Date.now() - 30 * 86400000));
  if (p === '/api/inbox/latest' && method === 'GET') {
    const latest = store.latestWithItems(user.id);
    const request = latest && Date.now() - latest.createdAt < 15 * 60000 && store.getRequest(latest.requestId, user.id);
    return send(200, request ? { title: `${request.title} · ${latest.items.some(i => i.changes) ? '새 소식' : '새 자료'} ${latest.items.length}건`, body: latest.items[0].title, url: `/?request=${request.id}#feed` } : { title: 'My Radar', body: '이 기기로 알림이 연결됐어요.', url: '/#feed' });
  }
  if (p === '/api/push' && method === 'POST') {
    const body = await readJson(req);
    if (!isPushEndpoint(body.endpoint)) return send(400, { error: '지원하지 않는 알림 주소예요.' });
    store.saveSub(user.id, { endpoint: body.endpoint, keys: body.keys });
    return send(200, { ok: true });
  }
  if (p === '/api/push/test' && method === 'POST') return send(200, { sent: await notify(user.id, { test: true }) });
  return send(404, { error: '찾을 수 없는 주소예요.' });
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const pathname = decodeURIComponent(url.pathname);
    const filename = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    const relative = path.relative(root, filename);
    if (relative.startsWith('..') || path.isAbsolute(relative)) { res.writeHead(403); res.end('Forbidden'); return; }
    const body = await readFile(filename);
    res.writeHead(200, { 'Content-Type': types[path.extname(filename)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  } catch (error) {
    if (res.headersSent) return res.end();
    if (url.pathname.startsWith('/api/')) {
      if (!error.status) console.error(error);
      res.writeHead(error.status || 500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: error.status ? error.message : '서버 오류가 발생했어요.' }));
    } else { res.writeHead(404); res.end('Not found'); }
  }
});
server.listen(port, host, () => console.log(`My Radar is ready at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`));

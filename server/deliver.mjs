// Collect → filter → verify conditions → keep only never-delivered items → store → notify.
import { normalizeUrl } from '../dist/engine.mjs';
import { splitList, findWord, excludedBy, checkConditions, nextDelivery, SOURCES } from '../dist/assistants.mjs';
import { fetchSource, fetchFeed, cacheKey } from './sources.mjs';
const TTL = 10 * 60000, cache = new Map();
// Collect once: every request with the same source + query (or the same feed) reuses one fetch for TTL.
// ponytail: per-process memory cache; move it to the DB when several instances run.
async function shared(key, load) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.items;
  const items = await load();
  cache.set(key, { at: Date.now(), items });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return items;
}
const defaultLoad = request => [
  ...request.sources.map(id => ({ name: SOURCES[id]?.label || id, run: () => shared(cacheKey(id, request), () => fetchSource(id, request)) })),
  ...request.feeds.map(url => ({ name: url, run: () => shared(`feed|${url}`, () => fetchFeed(url)) }))
];
export async function collect(request, load = defaultLoad) {
  const tasks = load(request);
  const settled = await Promise.allSettled(tasks.map(t => t.run()));
  const keywords = splitList(request.keywords);
  const errors = [], items = [], keys = new Set();
  settled.forEach((result, i) => {
    if (result.status === 'rejected') { errors.push({ source: tasks[i].name, error: result.reason?.message || '수집 실패', ...(result.reason?.suggest ? { suggest: result.reason.suggest } : {}) }); return; }
    for (const raw of result.value) {
      let key; try { key = normalizeUrl(raw.url); } catch { continue; }
      if (keys.has(key) || excludedBy(raw, request)) continue;
      if (keywords.length && !keywords.some(k => findWord(`${raw.title} ${raw.summary}`, k) >= 0)) continue;
      const checks = checkConditions(raw, request);
      if (request.strict && checks.some(c => c.status !== 'met')) continue;
      keys.add(key); items.push({ ...raw, key, checks, collectedAt: Date.now() });
    }
  });
  items.sort((a, b) => (b.published || '').localeCompare(a.published || ''));
  // A source whose results were all off-topic (error.filtered) answered fine, so it does not make the delivery "failed".
  return { items: items.slice(0, 40), errors, failed: tasks.length > 0 && settled.every(r => r.status === 'rejected' && !r.reason?.filtered) };
}
export async function deliver(store, request, slot, { notify, collectFn = collect } = {}) {
  if (!store.claim(request.id, request.userId, slot)) return null;
  try {
    const { items, errors, failed } = await collectFn(request);
    // Sources this request's owner rated less useful stay in the delivery but go last, marked so the screen can say why.
    const low = new Set(store.lowSources(request.id));
    const fresh = store.fresh(request.id, items).map(i => low.has(i.sourceName) ? { ...i, lowSource: true } : i).sort((a, b) => !!a.lowSource - !!b.lowSource);
    store.finish(request.id, slot, failed ? 'failed' : 'done', fresh, errors);
    if (fresh.length && notify) await notify(request.userId).catch(() => {});
  } catch (error) { store.finish(request.id, slot, 'failed', [], [{ source: '수집', error: error.message }]); }
  return store.delivery(request.id, slot);
}
// ponytail: due requests run one after another in one process; add a worker pool when a tick takes longer than a minute.
// A slot left 'running' by a crash is not retried, which favours "never twice" over "always once".
export function startScheduler(store, notify, { every = 60000, collectFn } = {}) {
  let busy = false;
  const tick = async (now = Date.now()) => {
    if (busy) return; busy = true;
    try {
      for (const request of store.due(now)) {
        store.setNext(request.id, nextDelivery(request, now));
        await deliver(store, request, request.nextAt, { notify, collectFn });
      }
    } finally { busy = false; }
  };
  const run = () => tick().catch(error => console.error('scheduler', error));
  const timer = setInterval(run, every);
  timer.unref();
  return { tick, ready: run(), stop: () => clearInterval(timer) };
}

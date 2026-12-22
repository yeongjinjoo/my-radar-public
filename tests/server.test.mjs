import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../server/store.mjs';
import { collect, deliver, startScheduler } from '../server/deliver.mjs';
import { cleanRequest, interpret, askClaude, dailyBudget } from '../server/requests.mjs';
import { isPushEndpoint, vapidKeys, vapidHeader } from '../server/push.mjs';
import { analyzeRequest } from '../dist/assistants.mjs';

const item = (n, extra = {}) => ({ url: `https://example.com/${n}?utm_source=x`, title: `자료 ${n}`, summary: '서울 근무 신입', published: `2026-10-1${n}T00:00:00Z`, sourceName: 'example.com', ...extra });
const setup = () => {
  const store = openStore(':memory:');
  const { user } = store.createUser();
  const request = { ...cleanRequest({ ...analyzeRequest('매일 오전 8시에 UX 기획 소식을 알려줘'), scope: '수도권 · 직원 100명 이상' }), id: 'r1' };
  store.saveRequest(user.id, request, 1000);
  return { store, user, request: store.getRequest('r1', user.id) };
};

test('a slot is delivered once, and already-delivered items never repeat', async () => {
  const { store, request } = setup();
  let calls = 0, pushes = 0;
  const collectFn = async () => { calls++; return { items: [1, 2].map(n => ({ ...item(n), key: `k${n}` })), errors: [] }; };
  const first = await deliver(store, request, 1000, { collectFn, notify: async () => pushes++ });
  assert.equal(first.items.length, 2);
  assert.equal(await deliver(store, request, 1000, { collectFn }), null);
  assert.equal(calls, 1);
  const next = await deliver(store, request, 2000, { collectFn, notify: async () => pushes++ });
  assert.equal(next.status, 'done'); assert.deepEqual(next.items, []);
  assert.equal(pushes, 1);
});
test('a delivered item comes back only when its title or fields change, with what changed', () => {
  const { store } = setup();
  const job = (fields, title = 'UX 기획 신입') => ({ key: 'job1', title, summary: '요약은 비교하지 않음', url: 'https://example.com/job1', fields });
  assert.equal(store.fresh('r1', [job({ 마감일: '26-10-31', 급여: '300만원' })]).length, 1);
  assert.deepEqual(store.fresh('r1', [{ ...job({ 마감일: '26-10-31', 급여: '300만원' }), summary: '검색마다 바뀌는 요약' }]), []);
  assert.deepEqual(store.fresh('r1', [job({ 마감일: '26-10-31' })]), []); // 급여 dropped out of this response
  assert.deepEqual(store.fresh('r1', [job({ 마감일: '26-10-31', 급여: '300만원' })]), []); // and came back unchanged
  const [changed] = store.fresh('r1', [job({ 마감일: '26-11-07', 급여: '300만원' }, 'UX 기획 신입 (연장)')]);
  assert.deepEqual(changed.changes, [{ field: '제목', from: 'UX 기획 신입', to: 'UX 기획 신입 (연장)' }, { field: '마감일', from: '26-10-31', to: '26-11-07' }]);
  assert.deepEqual(store.fresh('r1', [job({ 마감일: '26-11-07', 급여: '300만원' }, 'UX 기획 신입 (연장)')]), []);
  const [paper] = store.fresh('r1', [{ key: 'p1', title: 'Agents', fields: {} }]);
  assert.equal(paper.changes, undefined);
  assert.deepEqual(store.fresh('r1', [{ key: 'p1', title: 'Agents', fields: { '새 버전': '2026.11.05' } }])[0].changes, [{ field: '새 버전', from: '', to: '2026.11.05' }]);
});
test('sources marked less useful twice move to the end of later deliveries', async () => {
  const { store, request } = setup();
  const collectFn = async () => ({ items: [item(3, { sourceName: '광고일보' }), item(2), item(1, { sourceName: '광고일보' })].map((i, n) => ({ ...i, key: `k${n}` })), errors: [] });
  store.saveFeedback('r1', 'a', 'down', '광고일보');
  assert.deepEqual(store.lowSources('r1'), []);
  store.saveFeedback('r1', 'b', 'down', '광고일보'); store.saveFeedback('r1', 'b', 'down', '광고일보');
  store.saveFeedback('r1', 'c', 'down', 'example.com'); store.saveFeedback('r1', 'd', 'down', 'example.com'); store.saveFeedback('r1', 'e', 'up', 'example.com'); store.saveFeedback('r1', 'f', 'up', 'example.com');
  assert.deepEqual(store.lowSources('r1'), ['광고일보']);
  const { items } = await deliver(store, request, 1000, { collectFn });
  assert.deepEqual(items.map(i => [i.key, !!i.lowSource]), [['k1', false], ['k0', true], ['k2', true]]);
  store.saveFeedback('r1', 'a', null);
  assert.deepEqual(store.lowSources('r1'), []);
});
test('stats count deliveries, failures, items and ratings per request', async () => {
  const { store, user, request } = setup();
  await deliver(store, request, 1000, { collectFn: async () => ({ items: [1, 2].map(n => ({ ...item(n), key: `k${n}` })), errors: [] }) });
  await deliver(store, request, 2000, { collectFn: async () => { throw new Error('down'); } });
  store.saveFeedback('r1', 'k1', 'up', 'example.com'); store.saveFeedback('r1', 'k2', 'down', 'example.com');
  assert.deepEqual(store.stats(user.id, 0).map(r => ({ ...r })), [{ id: 'r1', runs: 2, failed: 1, items: 2, up: 1, down: 1 }]);
  assert.deepEqual(store.stats(store.createUser().user.id, 0), []);
  assert.deepEqual(store.stats(user.id, Date.now() + 1000), []);
});
test('items delivered before change tracking get a snapshot first, not a change', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'radar-'));
  const db = new DatabaseSync(path.join(dir, 'radar.db'));
  db.exec('CREATE TABLE seen(request_id TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(request_id, key))');
  db.prepare('INSERT INTO seen VALUES(?,?,?)').run('r1', 'old', 1); db.close();
  const store = openStore(dir);
  assert.deepEqual(store.fresh('r1', [{ key: 'old', title: '옛 자료', fields: { 마감일: '26-10-31' } }]), []);
  assert.equal(store.fresh('r1', [{ key: 'old', title: '옛 자료', fields: { 마감일: '26-11-07' } }])[0].changes[0].to, '26-11-07');
  store.close(); rmSync(dir, { recursive: true, force: true });
});
test('collect filters exclusions, dedupes tracking URLs, attaches evidence and reports failing sources', async () => {
  const request = { ...analyzeRequest('UX 기획 소식'), scope: '수도권 · 직원 100명 이상', exclusions: '광고' };
  const load = () => [
    { name: 'A', run: async () => [item(1), item(1), item(2, { title: '광고 자료' })] },
    { name: 'B', run: async () => { throw new Error('down'); } }
  ];
  const { items, errors, failed } = await collect(request, load);
  assert.equal(items.length, 1);
  assert.equal(items[0].key, 'https://example.com/1');
  assert.deepEqual(items[0].checks.map(c => c.status), ['met', 'unknown']);
  assert.match(items[0].checks[0].evidence, /서울/);
  assert.deepEqual(errors, [{ source: 'B', error: 'down' }]); assert.equal(failed, false);
  const strict = await collect({ ...request, strict: true }, load);
  assert.equal(strict.items.length, 0);
  const offTopic = await collect(request, () => [{ name: '뉴스', run: async () => { throw Object.assign(new Error('10건을 찾았지만'), { filtered: true }); } }]);
  assert.deepEqual([offTopic.errors, offTopic.failed], [[{ source: '뉴스', error: '10건을 찾았지만' }], false]);
});
test('the scheduler moves a due request to its next slot before collecting', async () => {
  const { store, user } = setup();
  const scheduler = startScheduler(store, null, { every: 3600000, collectFn: async () => ({ items: [], errors: [] }) });
  scheduler.stop();
  await scheduler.ready;
  const request = store.getRequest('r1', user.id);
  assert.ok(request.nextAt > Date.now());
  assert.equal(store.deliveries(user.id).length, 1);
});
test('requests from the client are whitelisted and validated', () => {
  const base = analyzeRequest('매주 월요일 오전 9시에 OpenAI 소식을 알려줘');
  const clean = cleanRequest({ ...base, sources: ['news', 'constructor', 'bogus'], feeds: ['https://openai.com/news/rss.xml', 'https://openai.com/news/rss.xml'], day: '9', extra: 'x' });
  assert.deepEqual(clean.sources, ['news']); assert.equal(clean.feeds.length, 1); assert.equal(clean.day, 6); assert.equal(clean.extra, undefined);
  assert.ok(cleanRequest({ ...base, time: '25:00' }).error);
  assert.ok(cleanRequest({ ...base, feeds: ['javascript:alert(1)'], sources: [] }).error);
  assert.ok(cleanRequest({ ...base, query: '', feeds: [] }).error);
});
test('push only goes to real push services, signed with the stored VAPID key', () => {
  assert.ok(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(!isPushEndpoint('https://169.254.169.254/x'));
  assert.ok(!isPushEndpoint('http://fcm.googleapis.com/x'));
  const store = openStore(':memory:');
  const keys = vapidKeys(store);
  assert.deepEqual(vapidKeys(store), keys);
  const [, jwt, k] = vapidHeader('https://fcm.googleapis.com/fcm/send/abc', keys).match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, keys.publicKey);
  const [head, body, sig] = jwt.split('.');
  assert.equal(JSON.parse(Buffer.from(body, 'base64url')).aud, 'https://fcm.googleapis.com');
  const raw = Buffer.from(keys.publicKey, 'base64url');
  const publicKey = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${body}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
});
test('interpret lets the model set judgment fields, keeps the rule-based schedule, and falls back to rules on failure', async () => {
  const prompt = '매주 월요일 오전 8시에 RAG와 AI Agent 관련 새 논문과 뉴스를 알려줘';
  const rules = await interpret(prompt, { llm: null });
  assert.equal(rules.query, 'RAG AI Agent');
  const model = { title: 'RAG 연구 비서', purpose: '', query: 'RAG', keywords: 'Agent, 에이전트', scope: '', exclusions: '', sources: ['arxiv', 'news', 'bogus'], frequency: 'daily', time: '23:00' };
  const r = await interpret(prompt, { llm: async () => model });
  assert.deepEqual([r.query, r.keywords, r.title, r.sources], ['RAG', 'Agent, 에이전트', 'RAG 연구 비서', ['arxiv', 'news']]);
  assert.deepEqual([r.frequency, r.day, r.time], ['weekly', 1, '08:00']);
  const warn = console.warn; console.warn = () => {};
  try {
    for (const llm of [async () => { throw new Error('down'); }, async () => ({ ...model, query: '', sources: [] }), async () => null])
      assert.deepEqual(await interpret(prompt, { llm }), rules);
  } finally { console.warn = warn; }
});
test('a filings request starts without insider shareholding reports unless the user asks for them', async () => {
  const read = (prompt, model) => interpret(prompt, { llm: model ? async () => model : null });
  assert.equal((await read('매일 오전 8시에 삼성전자 공시 알려줘')).exclusions, '소유상황보고서');
  assert.equal((await read('매일 오전 8시에 삼성전자 공시 알려줘, 광고는 제외')).exclusions, '광고, 소유상황보고서');
  assert.equal((await read('매일 오전 8시에 삼성전자 임원 주식 거래 공시 알려줘')).exclusions, '');
  assert.equal((await read('매일 오전 8시에 UX 기획 소식을 알려줘')).exclusions, '');
  const model = { title: '삼성 공시 비서', purpose: '', query: '삼성전자', keywords: '', scope: '', exclusions: '루머', sources: ['dart'] };
  assert.equal((await read('매일 오전 8시에 삼성전자 공시 알려줘', model)).exclusions, '루머, 소유상황보고서');
});
test('dailyBudget caps calls per user and in total, and resets on the next Korean day', () => {
  let t = Date.UTC(2026, 10, 8, 14, 0); // 23:00 KST
  const take = dailyBudget({ perUser: 2, total: 3 }, () => t);
  assert.deepEqual([take('a'), take('a'), take('a'), take('b'), take('c')], [true, true, false, true, false]);
  t += 3600000; // 00:00 KST next day
  assert.equal(take('a'), true);
});
test('askClaude sends a structured-output request and rejects anything but a finished answer', async () => {
  let sent;
  const reply = (body, ok = true) => async (url, init) => { sent = { url, init }; return { ok, status: ok ? 200 : 529, json: async () => body }; };
  const out = await askClaude('AI 소식', { key: 'test', fetchFn: reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"query":"AI"}' }] }) });
  assert.deepEqual(out, { query: 'AI' });
  const body = JSON.parse(sent.init.body);
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(sent.init.headers['x-api-key'], 'test');
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.deepEqual(body.output_config.format.schema.properties.sources.items.enum, ['news', 'web', 'blog', 'paper', 'arxiv', 'jobs', 'dart']);
  await assert.rejects(askClaude('x', { key: 'test', fetchFn: reply({}, false) }), /529/);
  await assert.rejects(askClaude('x', { key: 'test', fetchFn: reply({ stop_reason: 'refusal', content: [] }) }), /refusal/);
});

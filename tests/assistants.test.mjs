import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRequest, extractQuery, scheduleLabel, nextDelivery, activeAssistants, validateRequest, scheduleDrift, checkConditions, excludedBy, findWord, REQUEST_EXAMPLES } from '../dist/assistants.mjs';

test('English words match whole words (plurals too), Korean words match inside words', () => {
  const cases = [
    ['Storage for AI agents', 'RAG', false], ['RAG for AI agents', 'rag', true], ['Training data', 'AI', false],
    ['Agents and tools', 'agent', true], ['Linux 서버 운영', 'UX', false], ['UX/UI 디자이너 신입', 'ux', true],
    ['AI가 만든 요약', 'AI', true], ['AI 에이전트를 만든다', '에이전트', true], ['C++ engineer', 'c++', true], ['Read this', 'ad', false],
    ['Agentic RAG systems', 'agent', true], ['Raging debate', 'rag', false], ['Trained models', 'train', true]
  ];
  for (const [text, word, hit] of cases) assert.equal(findWord(text, word) >= 0, hit, `${word} in ${text}`);
  assert.equal(findWord('Hello, RAG', 'rag'), 7);
  assert.deepEqual(checkConditions({ title: 'Linux 운영 담당', summary: '' }, { scope: 'UX' }), [{ condition: 'UX', status: 'unknown' }]);
  assert.equal(excludedBy({ title: 'Read this first', summary: '' }, { exclusions: 'ad' }), undefined);
});

test('a job request keeps the original words and splits search phrase, conditions and source', () => {
  const prompt = '매일 오후 6시에 수도권에서 직원 100명 이상 기업의 신입 UX 기획 채용공고를 찾아줘. 마감일과 지원 자격, 원문을 함께 알려줘.';
  const r = analyzeRequest(prompt);
  assert.equal(r.prompt, prompt);
  assert.equal(r.query, 'UX 기획');
  assert.equal(r.scope, '수도권 · 신입 · 직원 100명 이상');
  assert.deepEqual(r.sources, ['jobs']);
  assert.equal(r.time, '18:00');
});
test('there are no categories: any subject becomes a search phrase with general sources', () => {
  const r = analyzeRequest('희귀한 남미 난초 재배 관련 자료를 주기적으로 찾아줘');
  assert.equal(r.query, '남미 난초 재배');
  assert.deepEqual(r.sources, ['news', 'web']);
  assert.equal(r.kind, undefined);
  assert.equal(extractQuery('매주 월요일 오전 8시에 AI 에이전트 관련 새로운 연구와 공식 발표를 정리해 줘. 광고성 글은 제외해 줘.', { exclusions: '광고' }), 'AI 에이전트 연구');
});
test('named companies add their official announcement feeds; papers add arXiv', () => {
  const r = analyzeRequest(REQUEST_EXAMPLES.find(e => e.id === 'competitor').prompt);
  assert.deepEqual(r.feeds, ['https://openai.com/news/rss.xml', 'https://blog.google/rss/']);
  assert.equal(r.format, 'compare');
  assert.ok(analyzeRequest('매주 AI 논문을 정리해줘').sources.includes('arxiv'));
  assert.equal(analyzeRequest('매일 아침 8시에 전기차 보조금 뉴스를 알려줘').query, '전기차 보조금'); // 뉴스·기사 name the source, not the subject
});
test('only stated exclusions are extracted, never the subject next to them', () => {
  const r = analyzeRequest('매주 일본 여행 소식을 모아줘. 광고성 여행 상품은 제외해 줘.');
  assert.equal(r.exclusions, '광고');
  assert.equal(analyzeRequest('루머 말고 공식 일정만 알려줘').exclusions, '루머');
});
test('time words without a number, minutes and bare weekdays are understood', () => {
  assert.equal(analyzeRequest('매일 저녁, 신입 UX 공고를 찾아줘').time, '19:00');
  assert.equal(analyzeRequest('매일 오전 8시 30분에 알려줘').time, '08:30');
  assert.equal(analyzeRequest('매일 오후 6시 반에 알려줘').time, '18:30');
  assert.equal(analyzeRequest('매일 밤 12시에 알려줘').time, '00:00');
  const r = analyzeRequest('월요일마다 AI 논문을 정리해줘'); assert.equal(r.frequency, 'weekly'); assert.equal(r.day, 1);
  assert.equal(analyzeRequest('이직 준비를 위해 매주 채용 소식을 알려줘').purpose, '이직 준비');
});
test('an edited schedule is flagged against the verbatim original, but defaults are not', () => {
  const r = analyzeRequest('매주 월요일 오전 8시에 AI 트렌드를 정리해 줘');
  assert.equal(scheduleDrift(r), null);
  assert.equal(scheduleDrift({ ...r, frequency: 'daily', time: '18:00' }), '매주 월요일 08:00');
  assert.equal(scheduleDrift({ ...r, day: 3 }), '매주 월요일 08:00');
  const timeOnly = analyzeRequest('오후 6시에 AI 소식을 알려줘');
  assert.equal(scheduleDrift({ ...timeOnly, frequency: 'weekly' }), null);
  assert.equal(scheduleDrift({ ...timeOnly, time: '07:00' }), '18:00');
  assert.equal(scheduleDrift({ ...analyzeRequest('AI 트렌드를 정리해 줘'), frequency: 'monthly', time: '21:00' }), null);
});
test('each condition is met only with text or field evidence, otherwise unknown', () => {
  const job = { title: 'UX 기획자', summary: '레이더랩', fields: { 근무지역: '서울 강남구', 경력: '경력무관' } };
  const checks = checkConditions(job, { scope: '수도권 · 신입 · 직원 100명 이상' });
  assert.deepEqual(checks.map(c => c.status), ['met', 'met', 'unknown']);
  assert.match(checks[0].evidence, /근무지역: 서울/);
  assert.deepEqual(checkConditions(job, { scope: '' }), []);
});
test('next delivery uses Seoul time, weekdays, weekly days and month boundaries', () => {
  assert.equal(nextDelivery({ enabled: true, frequency: 'daily', time: '08:00' }, Date.parse('2026-10-14T00:00:00Z')), Date.parse('2026-10-14T23:00:00Z'));
  const now = Date.parse('2026-10-16T01:00:00Z');
  assert.equal(nextDelivery({ enabled: true, frequency: 'weekdays', time: '09:00' }, now), Date.parse('2026-10-19T00:00:00Z'));
  assert.equal(nextDelivery({ enabled: true, frequency: 'weekly', day: 5, time: '09:00' }, now), Date.parse('2026-10-23T00:00:00Z'));
  assert.equal(nextDelivery({ enabled: true, frequency: 'monthly', time: '09:00' }, Date.parse('2026-12-31T00:00:00Z')), Date.parse('2027-01-01T00:00:00Z'));
  assert.equal(nextDelivery({ enabled: false, frequency: 'daily', time: '08:00' }), null);
  assert.equal(scheduleLabel({ frequency: 'weekly', day: 5, time: '09:00' }), '매주 금요일 09:00');
});
test('Free limits active assistants without deleting requests', () => {
  const state = { assistants: [1, 2, 3, 4].map(n => ({ ...analyzeRequest(`요청 ${n}번 AI 소식 알려줘`), id: `r${n}` })) };
  assert.equal(activeAssistants(state, 'free').length, 3); assert.equal(state.assistants.length, 4);
  state.assistants[0].enabled = false; assert.equal(activeAssistants(state, 'free').length, 2);
});
test('request validation rejects invalid schedules and requests with nothing to search', () => {
  const r = analyzeRequest('매일 AI 트렌드를 요약해서 알려줘');
  assert.equal(validateRequest(r), null);
  assert.ok(validateRequest({ ...r, time: '25:00' }));
  assert.ok(validateRequest({ ...r, prompt: 'AI' }));
  assert.ok(validateRequest({ ...r, sources: [], feeds: [] }));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUrl, effectivePlan, startTrial, trialDaysLeft, monthKey, summarizeActivity } from '../dist/engine.mjs';
const base = () => ({ assistants: [{ id: 'r1' }], plan: 'demo', trialStartedAt: null });
const now = Date.parse('2026-10-14T03:00:00Z');
test('tracking URL variants collapse without removing meaningful query parameters', () => {
  assert.equal(normalizeUrl('https://example.com/item/?id=12&utm_source=a#x'), 'https://example.com/item/?id=12');
});
test('trial cannot begin before profile, first request and notification choice are ready', () => {
  assert.throws(() => startTrial(base(), '', 'preview', now));
  assert.throws(() => startTrial({ ...base(), assistants: [] }, '테스트', 'preview', now));
  assert.throws(() => startTrial(base(), '테스트', 'unknown', now));
  const state = startTrial(base(), '테스트', 'preview', now);
  assert.equal(effectivePlan(state, now), 'trial'); assert.equal(trialDaysLeft(state, now), 30);
});
test('trial expires exactly at 30 days and reopening onboarding never resets it', () => {
  const state = startTrial(base(), '테스트', 'preview', now);
  const end = now + 30 * 86400000;
  assert.equal(effectivePlan(state, end - 1), 'trial'); assert.equal(effectivePlan(state, end), 'free');
  assert.equal(startTrial(state, '새 이름', 'preview', now + 86400000).trialStartedAt, now);
  assert.equal(startTrial(state, '새 이름', 'preview', now + 31 * 86400000).plan, 'free');
});
test('monthly reports count unique items and obey Seoul month boundaries', () => {
  const boundary = Date.parse('2026-09-30T15:01:00Z');
  assert.equal(monthKey(boundary), monthKey(now));
  const log = [
    { type: 'feed_impression', articleId: 'a', at: boundary }, { type: 'feed_impression', articleId: 'a', at: now },
    { type: 'feed_impression', articleId: 'old', at: Date.parse('2026-09-30T14:59:00Z') },
    { type: 'source_open', articleId: 'a', entity: 'r1', at: now }, { type: 'source_open', articleId: 'a', entity: 'r1', at: now },
    { type: 'save', articleId: 'a', at: now }, { type: 'feedback_up', articleId: 'a', at: now }
  ];
  const report = summarizeActivity(log, monthKey(now));
  assert.deepEqual([report.delivered, report.sources, report.saved, report.useful], [1, 1, 1, 1]);
  assert.deepEqual(report.topEntities, [['r1', 2]]);
});

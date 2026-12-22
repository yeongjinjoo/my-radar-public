export const STORAGE_KEY = 'my-radar.v1';
export const TRIAL_DAYS = 30;
const DAY = 86400000;
// Same page reached through tracking links counts once.
export function normalizeUrl(value) {
  const url = new URL(value);
  for (const key of [...url.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(key)) url.searchParams.delete(key);
  url.hash = '';
  return url.href.replace(/\/$/, '');
}
// What a later delivery compares for the same link: the title and the structured fields (deadline, version, salary…).
// Summaries are left out because search engines rewrite snippets per query, which would look like edits.
export const itemSnapshot = item => ({ 제목: item.title, ...item.fields });
// Values that are new or different now. A value that disappears is not a change: sources drop optional fields between calls.
export const itemChanges = (before, item) => Object.entries(itemSnapshot(item))
  .filter(([field, value]) => value && before[field] !== value).map(([field, to]) => ({ field, from: before[field] || '', to }));
export function effectivePlan(state, now = Date.now()) {
  if (state.plan === 'trial' && (!state.trialStartedAt || now >= state.trialStartedAt + TRIAL_DAYS * DAY)) return 'free';
  return state.plan || 'demo';
}
export function trialDaysLeft(state, now = Date.now()) {
  if (!state.trialStartedAt) return TRIAL_DAYS;
  return Math.max(0, Math.min(TRIAL_DAYS, Math.ceil((state.trialStartedAt + TRIAL_DAYS * DAY - now) / DAY)));
}
export function startTrial(state, profileName, notificationChoice, now = Date.now()) {
  if (!profileName.trim() || !state.assistants?.length || !['preview', 'browser'].includes(notificationChoice)) throw new Error('프로필, 첫 요청, 알림 방식을 먼저 설정해 주세요.');
  return { ...state, name: profileName.trim().slice(0, 24), onboarded: true, plan: state.trialStartedAt ? effectivePlan(state, now) : 'trial', trialStartedAt: state.trialStartedAt || now, notificationChoice };
}
export function monthKey(time = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit' }).format(new Date(time));
}
export function summarizeActivity(log, month = monthKey()) {
  const events = log.filter(event => Number.isFinite(event.at) && monthKey(event.at) === month);
  const unique = type => new Set(events.filter(event => event.type === type).map(event => event.articleId).filter(Boolean));
  const counts = {};
  for (const event of events.filter(e => e.type === 'source_open' && e.entity)) counts[event.entity] = (counts[event.entity] || 0) + 1;
  return { delivered: unique('feed_impression').size, sources: unique('source_open').size, useful: unique('feedback_up').size, saved: unique('save').size, topEntities: Object.entries(counts).sort((a, b) => b[1] - a[1]), events };
}

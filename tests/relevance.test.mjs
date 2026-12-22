// Relevance evaluation on real Google News titles (collected 2026-11-16, hand-labelled; see tests/fixtures/relevance.json).
// recall = relevant titles kept / relevant titles; wrong = off-topic titles kept / titles kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { relevant } from '../server/sources.mjs';
const cases = JSON.parse(readFileSync(new URL('./fixtures/relevance.json', import.meta.url), 'utf8'));
export function score(synonyms = true) {
  let wanted = 0, kept = 0, hit = 0;
  const rows = cases.map(c => {
    const items = c.items.map(i => ({ ...i, summary: '' }));
    let out; try { out = relevant(items, c.query, synonyms ? c.synonyms : ''); } catch { out = []; }
    const good = out.filter(i => i.relevant).length, all = items.filter(i => i.relevant).length;
    wanted += all; kept += out.length; hit += good;
    return `${c.query}: ${good}/${all} kept, ${out.length - good} off-topic`;
  });
  return { recall: hit / wanted, wrong: kept ? (kept - hit) / kept : 0, rows };
}
test('relevance filter keeps most on-topic titles and few off-topic ones', t => {
  const plain = score(false), full = score();
  for (const [name, s] of [['query words only', plain], ['with synonyms', full]]) t.diagnostic(`${name}: recall ${(s.recall * 100).toFixed(0)}%, wrong ${(s.wrong * 100).toFixed(0)}% | ${s.rows.join(' | ')}`);
  assert.ok(full.recall >= plain.recall && full.recall >= 0.7, 'recall dropped');
  assert.ok(full.wrong <= 0.05, 'off-topic titles got through');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { probeFewerWords, parseFeed, parseArxiv, parseWork24, parseOpenAlex, parseDart, parseCorpCodes, matchCorps, findCorps, unzipFirst, arxivUrl, arxivTerms, relevant } from '../server/sources.mjs';
import { analyzeRequest } from '../dist/assistants.mjs';
import { isoDate, assertPublicUrl } from '../server/net.mjs';

test('RSS and Atom feeds yield links, plain-text summaries and dates', () => {
  const rss = `<rss><channel><title>OpenAI News</title><item><title><![CDATA[Introducing <b>X</b> &amp; Y]]></title><link>https://openai.com/index/x/</link><description>&lt;p&gt;Hello&lt;/p&gt; world</description><pubDate>Tue, 13 Oct 2026 17:00:00 GMT</pubDate></item><item><title>No link</title></item></channel></rss>`;
  assert.deepEqual(parseFeed(rss), [{ url: 'https://openai.com/index/x/', title: 'Introducing X & Y', summary: 'Hello world', published: '2026-10-13T17:00:00.000Z', sourceName: 'OpenAI News' }]);
  const atom = `<feed><title>Blog</title><entry><title>Post</title><link rel="alternate" href="https://blog.example.com/p"/><summary>Short</summary><updated>2026-10-01T00:00:00Z</updated></entry></feed>`;
  assert.equal(parseFeed(atom)[0].url, 'https://blog.example.com/p');
});
test('arXiv entries keep the paper link and drop malformed rows', () => {
  const xml = `<feed><title>arXiv</title><entry><id>http://arxiv.org/abs/2610.18874v2</id><updated>2026-10-14T01:00:00Z</updated><published>2026-10-13T17:59:00Z</published><title>Agents &amp; Tools:
  A Study</title><summary> We study &lt;agents&gt;. </summary><author><name>Kim A</name></author><author><name>Lee B</name></author><author><name>Park C</name></author><author><name>Choi D</name></author></entry><entry><id>not-a-paper</id><title>Broken</title></entry></feed>`;
  const items = parseArxiv(xml);
  assert.equal(items.length, 1);
  assert.equal(items[0].url, 'https://arxiv.org/abs/2610.18874');
  assert.equal(items[0].title, 'Agents & Tools: A Study');
  assert.equal(items[0].summary, 'We study <agents>.');
  assert.equal(items[0].sourceName, 'arXiv · Kim A, Lee B, Park C 외 1명');
  assert.deepEqual(items[0].fields, { '새 버전': '2026.10.14' });
});
test('arXiv search needs every search word and any one keyword, using only plain English terms of three or more letters', () => {
  assert.deepEqual(arxivTerms({ query: 'AI 에이전트 agent', keywords: 'RAG, x) OR cat:math' }), { all: [['agent']], any: ['RAG'] });
  assert.deepEqual(arxivTerms({ query: 'RAG, AI Agent', keywords: '' }), { all: [['RAG'], ['Agent']], any: [] });
  const query = terms => new URL(arxivUrl(terms)).searchParams.get('search_query');
  assert.equal(query({ all: [['RAG', 'Agent']] }), '(cat:cs.AI OR cat:cs.CL OR cat:cs.LG) AND all:"RAG" AND all:"Agent"');
  assert.equal(query({ all: [['RAG'], ['LLM', 'Agent']] }), '(cat:cs.AI OR cat:cs.CL OR cat:cs.LG) AND ((all:"RAG") OR (all:"LLM" AND all:"Agent"))');
  assert.equal(query({ all: [['agent']], any: ['retrieval', 'memory'] }), '(cat:cs.AI OR cat:cs.CL OR cat:cs.LG) AND all:"agent" AND (all:"retrieval" OR all:"memory")');
  assert.equal(query({ all: [['x") OR cat:math']] }), '(cat:cs.AI OR cat:cs.CL OR cat:cs.LG)');
});
test('search results must contain every search word, and a source whose results are all off-topic says so', async () => {
  const items = ['Storage for AI agents', 'RAG pipelines for AI agents', 'AI 에이전트를 위한 RAG 검색'].map(title => ({ title, summary: '' }));
  assert.deepEqual(relevant(items, 'RAG AI Agent').map(i => i.title), ['RAG pipelines for AI agents']);
  assert.deepEqual(relevant(items, 'RAG 에이전트').map(i => i.title), ['AI 에이전트를 위한 RAG 검색']);
  assert.deepEqual(relevant([], 'RAG'), []);
  // Commas separate alternatives: one whole phrase is enough.
  assert.deepEqual(relevant(items, 'RAG, AI Agent').map(i => i.title), items.map(i => i.title));
  assert.deepEqual(relevant(items, 'RAG 파이프라인, Storage').map(i => i.title), ['Storage for AI agents']);
  // When nothing passes, the error names the one word to drop and the query that would then match.
  assert.throws(() => relevant([{ title: '전기차 보조금 확대', summary: '' }, { title: '전기차 판매 급증', summary: '' }, { title: '수소 뉴스', summary: '' }], '전기차 보조금 뉴스, 수소차'), e => e.filtered && /‘뉴스’ 없이 찾으면 1건/.test(e.message) && JSON.stringify(e.suggest) === JSON.stringify({ drop: '뉴스', count: 1, query: '전기차 보조금, 수소차' }));
  // The search engine itself found nothing: one word less is searched, and the best such query is offered.
  const search = async q => q === '전기차 보조금' ? [{ title: '전기차 보조금 확대', summary: '' }, { title: '전기차 충전', summary: '' }] : [];
  await assert.rejects(probeFewerWords(search, '전기차 보조금 혜택안내문'), e => e.filtered && JSON.stringify(e.suggest) === JSON.stringify({ drop: '혜택안내문', count: 1, query: '전기차 보조금' }));
  assert.equal(await probeFewerWords(async () => [], '전기차 보조금'), undefined);
  assert.equal(await probeFewerWords(search, '전기차'), undefined);
  assert.throws(() => relevant([{ title: '클라비, 장관 표창 수상', summary: '' }], 'RAG AI Agent'), e => e.filtered === true && /1건을 찾았지만 검색할 말\(RAG · AI · Agent\)/.test(e.message));
});
test('OpenAlex papers use the DOI link, rebuild the abstract in word order, and drop entries without a link', () => {
  const json = JSON.stringify({ results: [
    { id: 'https://openalex.org/W1', doi: 'https://doi.org/10.29056/jncist.2026.10.02', title: 'Design of a RAG-Based Translation System', publication_date: '2026-10-27', primary_location: { source: { display_name: '차세대컨버전스정보서비스기술논문지' } }, abstract_inverted_index: { RAG: [1], 'This': [0], works: [2] } },
    { id: '', doi: null, title: 'No link', primary_location: null }
  ] });
  const items = parseOpenAlex(json);
  assert.equal(items.length, 1);
  assert.equal(items[0].url, 'https://doi.org/10.29056/jncist.2026.10.02');
  assert.equal(items[0].summary, 'This RAG works');
  assert.equal(items[0].sourceName, '차세대컨버전스정보서비스기술논문지 · OpenAlex');
  assert.ok(items[0].published.startsWith('2026-10-2'));
});
test('job postings keep company, region, career and deadline as checkable fields', () => {
  const xml = `<wantedRoot><total>1</total><wanted><wantedAuthNo>K1</wantedAuthNo><company>레이더랩</company><title>UX 기획 신입</title><sal>월급 300만원</sal><region>서울 강남구</region><career>신입</career><minEdubg>대졸</minEdubg><regDt>26-10-13</regDt><closeDt>26-10-31</closeDt><wantedInfoUrl>https://www.work24.go.kr/wk/a/b/1500/empDetailAuthView.do?wantedAuthNo=K1</wantedInfoUrl></wanted></wantedRoot>`;
  const [job] = parseWork24(xml);
  assert.equal(job.title, 'UX 기획 신입');
  assert.deepEqual(job.fields, { 회사: '레이더랩', 근무지역: '서울 강남구', 경력: '신입', 학력: '대졸', 급여: '월급 300만원', 마감일: '26-10-31' });
  assert.equal(job.published, '2026-10-12T15:00:00.000Z');
  assert.throws(() => parseWork24('<wantedRoot><message>유효하지 않은 인증키</message></wantedRoot>'), /유효하지 않은 인증키/);
});
test('OpenDART filings link to the DART viewer, and the company list is read from its ZIP', () => {
  const json = JSON.stringify({ status: '000', message: '정상', list: [
    { corp_cls: 'Y', corp_name: '삼성전자', corp_code: '00126380', stock_code: '005930', report_nm: '[기재정정]주요사항보고서(자기주식취득결정)  ', rcept_no: '20261105000123', flr_nm: '삼성전자', rcept_dt: '20261105', rm: '유' },
    { corp_name: '삼성전자', report_nm: '깨진 행', rcept_no: 'x' }
  ] });
  assert.deepEqual(parseDart(json), [{ url: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261105000123', title: '[기재정정]주요사항보고서(자기주식취득결정)', summary: '삼성전자 공시 · 제출인 삼성전자', published: '2026-11-04T15:00:00.000Z', sourceName: '삼성전자 · DART' }]);
  assert.deepEqual(parseDart('{"status":"013","message":"조회된 데이타가 없습니다."}'), []);
  assert.throws(() => parseDart('{"status":"010","message":"등록되지 않은 인증키입니다."}'), /등록되지 않은 인증키/);
  // A correction points at the filing it corrects only when exactly one earlier filing matches.
  const filing = (rcept_no, report_nm, flr_nm = '삼성전자') => ({ corp_name: '삼성전자', report_nm, rcept_no, flr_nm, rcept_dt: rcept_no.slice(0, 8) });
  const linked = parseDart(JSON.stringify({ status: '000', list: [
    filing('20261110000001', '[기재정정]사업보고서 (2025.12)'), filing('20261101000001', '사업보고서 (2025.12)'),
    filing('20261109000001', '[기재정정]임원ㆍ주요주주특정증권등소유상황보고서', '홍길동'), filing('20261103000001', '임원ㆍ주요주주특정증권등소유상황보고서', '홍길동'), filing('20261102000001', '임원ㆍ주요주주특정증권등소유상황보고서', '홍길동'),
    filing('20261108000001', '[기재정정]분기보고서 (2026.09)'), filing('20261107000001', '[첨부추가]사업보고서 (2025.12)')
  ] }));
  assert.deepEqual(linked.map(i => i.corrects), [{ url: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261101000001', published: '2026-10-31T15:00:00.000Z' }, undefined, undefined, undefined, undefined, undefined, undefined]);
  // A ZIP written with a data descriptor: the local header has no sizes, only the central directory does.
  const xml = '<result><list><corp_code>00126380</corp_code><corp_name>삼성전자</corp_name><stock_code>005930</stock_code></list><list><corp_code>00999999</corp_code><corp_name>삼성전자</corp_name><stock_code> </stock_code></list><list><corp_code>00888888</corp_code><corp_name>레이더랩</corp_name><stock_code></stock_code></list></result>';
  const data = deflateRawSync(Buffer.from(xml)), name = Buffer.from('CORPCODE.xml');
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 6); local.writeUInt16LE(8, 8); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(xml.length, 24); central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt32LE(30 + name.length + data.length, 16);
  const byName = parseCorpCodes(unzipFirst(Buffer.concat([local, name, data, central, name, end])));
  assert.deepEqual(matchCorps(byName, ['삼성전자']).map(c => c.code), ['00126380']);
  assert.deepEqual(matchCorps(byName, ['레이더랩', '없는회사']).map(c => c.code), ['00888888']);
  assert.throws(() => unzipFirst(Buffer.from('<?xml version="1.0"?><result><status>010</status><message>등록되지 않은 인증키입니다.</message></result>')), /등록되지 않은 인증키/);
  assert.ok(analyzeRequest('매일 아침 삼성전자 공시를 알려줘').sources.includes('dart'));
});
test('company names match across case, spacing, English names, letter readings and one-letter typos, never short words', async () => {
  const corp = (code, name, eng, stock = '') => `<list><corp_code>${code}</corp_code><corp_name>${name}</corp_name><corp_eng_name>${eng}</corp_eng_name><stock_code>${stock}</stock_code></list>`;
  const byKey = parseCorpCodes(`<result>${[corp('1', 'NAVER', 'NAVER Corporation', '035420'), corp('2', 'LG전자', 'LG ELECTRONICS INC.', '066570'), corp('3', 'LG', 'LG Corp.', '003550'),
    corp('4', '카카오', 'Kakao Corp.', '035720'), corp('5', '자강', 'JAKANG', '000001'), corp('6', '에이앤아이', 'A&amp;I'), corp('7', '삼성전자', 'SAMSUNG ELECTRONICS', '005930'), corp('8', '삼성전기', 'SAMSUNG ELECTRO-MECHANICS', '009150')].join('')}</result>`);
  const names = (...words) => matchCorps(byKey, words).map(c => c.name).join('+');
  for (const w of ['naver', 'NAVER', 'Naver', 'NAVER Corp.']) assert.equal(names(w), 'NAVER');
  assert.equal(names('엘지전자'), 'LG전자');
  assert.equal(names('LG', '전자'), 'LG전자'); // the longest run of words wins
  assert.equal(names('kakao'), '카카오');
  assert.equal(names('카캉오'), '카카오'); // one jamo off
  assert.equal(names('주가'), ''); // too short to correct (자강 is one jamo away)
  assert.equal(names('AI'), ''); // unlisted companies are reached only by their Korean name
  assert.equal(names('삼성전지'), ''); // 삼성전자 and 삼성전기 tie, so no guess
  assert.equal(names('카카오', '공시'), '카카오');
  // Claude names the company for what local matching misses; only names in the DART list count, once per phrase.
  const asked = [];
  const llm = async prompt => { asked.push(prompt); return { companies: { '네이버': ['NAVER'], '없는 회사명': ['가짜회사'] }[prompt] || [] }; };
  assert.deepEqual((await findCorps(byKey, '카카오 공시, 네이버', { llm })).map(c => c.name), ['카카오', 'NAVER']);
  assert.deepEqual((await findCorps(byKey, '없는 회사명', { llm })).map(c => c.name), []);
  await findCorps(byKey, '네이버', { llm });
  assert.deepEqual(asked, ['네이버', '없는 회사명']);
  assert.deepEqual((await findCorps(byKey, '네이버 테스트', { llm: null })).map(c => c.name), []);
});
test('Korean compact dates are read as Seoul dates', () => {
  assert.equal(isoDate('20261014'), '2026-10-13T15:00:00.000Z');
  assert.equal(isoDate(''), '');
  assert.equal(isoDate('not a date'), '');
});
test('user-supplied feed URLs cannot target the server network', async () => {
  for (const url of ['http://127.0.0.1/feed', 'http://10.0.0.5/', 'http://[::1]/', 'file:///etc/passwd', 'http://169.254.169.254/latest']) await assert.rejects(assertPublicUrl(url));
});

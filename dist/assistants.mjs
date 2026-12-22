// A request is the product's primary object. There are no categories: the user's own words decide
// what to search, where to look, which conditions must hold, what to drop and when to deliver.
// Interpretation starts rule-based here; the server reaches it only through interpret() in server/requests.mjs,
// which lets Claude refine the judgment fields when a key is set.
export const REQUEST_EXAMPLES = [
  {id:'ai',name:'AI 트렌드',icon:'spark',prompt:'매주 월요일 오전 8시에 AI 에이전트 관련 새로운 연구와 공식 발표를 정리해 줘. 광고성 글은 제외해 줘.'},
  {id:'jobs',name:'맞춤 채용',icon:'search',prompt:'매일 오후 6시에 수도권에서 직원 100명 이상 기업의 신입 UX 기획 채용공고를 찾아줘. 마감일과 지원 자격, 원문을 함께 알려줘.'},
  {id:'competitor',name:'경쟁사 소식',icon:'radar',prompt:'매주 금요일 오전 9시에 OpenAI와 Google의 신제품과 기술 업데이트를 비교해 줘. 공식 발표에서 확인되는 변화만 알려줘.'},
  {id:'travel',name:'여행 준비',icon:'leaf',prompt:'매주 수요일 오전 8시에 일본 여행 안전 안내와 현지 소식을 모아줘. 광고성 여행 상품은 제외해 줘.'},
  {id:'creator',name:'팬 소식',icon:'bell',prompt:'매일 저녁 7시에 좋아하는 스트리머의 방송 일정과 행사 소식을 모아줘. 루머는 제외해 줘.'},
  {id:'opportunity',name:'공모전',icon:'report',prompt:'매주 월요일 오전 9시에 대학생 디자인 공모전 소식을 찾아줘. 마감일과 주최기관 원문을 함께 알려줘.'},
  {id:'country',name:'국가 · 시장',icon:'report',prompt:'매월 1일 오전 9시에 베트남 소비 트렌드 보고서와 통계 자료를 찾아줘.'},
  {id:'custom',name:'무엇이든',icon:'plus',prompt:''}
];
// Where an assistant can look. `key` names the operator credential a source needs.
export const SOURCES = {
  news:{label:'뉴스',note:'네이버 뉴스 · 키가 없으면 Google 뉴스'},
  web:{label:'웹문서',key:'naver'},
  blog:{label:'블로그',key:'naver'},
  paper:{label:'국내 논문',note:'OpenAlex · 키 없이'},
  arxiv:{label:'해외 논문 arXiv',note:'영문 검색어만'},
  jobs:{label:'채용공고 고용24',key:'work24'},
  dart:{label:'기업 공시 DART',key:'dart'}
};
// Official announcement feeds, added automatically when a request names the company.
export const OFFICIAL_FEEDS = [
  {name:'OpenAI',re:/OpenAI|오픈AI|오픈에이아이/i,url:'https://openai.com/news/rss.xml'},
  {name:'Google',re:/Google|구글/i,url:'https://blog.google/rss/'},
  {name:'Google DeepMind',re:/DeepMind|딥마인드/i,url:'https://deepmind.google/blog/rss.xml'},
  {name:'NVIDIA',re:/NVIDIA|엔비디아/i,url:'https://nvidianews.nvidia.com/releases.xml'},
  {name:'Microsoft',re:/Microsoft|마이크로소프트/i,url:'https://blogs.microsoft.com/feed/'},
  {name:'Meta',re:/\bMeta\b|메타 ?플랫폼/i,url:'https://about.fb.com/feed/'},
  {name:'삼성전자',re:/삼성전자|Samsung Electronics/i,url:'https://news.samsung.com/global/feed'}
];
const KST=9*3600000;
const weekdays=['일','월','화','수','목','금','토'];
const FREQ_RE=/매일|평일|매주|매월|[일월화수목금토]요일/;
const PART_HOUR={아침:8,점심:12,저녁:19};
const EXCLUDE_WORDS=['광고','협찬','홍보','루머','사생활','스포일러','유료'];
function parseTime(prompt){
  const m=prompt.match(/(새벽|오전|오후|아침|점심|저녁|밤)?\s*(\d{1,2})시(?:\s*(\d{1,2})분|\s*(반))?/);
  if(!m){const part=Object.keys(PART_HOUR).find(p=>prompt.includes(p));return {hour:part?PART_HOUR[part]:8,minute:0,said:!!part};}
  let hour=Number(m[2]);const minute=m[3]?Number(m[3]):m[4]?30:0;
  if(['오후','저녁','밤'].includes(m[1])&&hour<12)hour+=12;
  if(['오전','새벽','밤'].includes(m[1])&&hour===12||hour===24)hour=0;
  return hour>23||minute>59?{hour:8,minute:0,said:false}:{hour,minute,said:true};
}
export const splitList=value=>String(value||'').split(/[,，·\n]/).map(s=>s.trim()).filter(Boolean);
const PARTICLE=/(?:에서|에게|으로|까지|부터|이랑|이나|와|과|을|를|이|가|은|는|의|에|로|도|만|랑)$/;
const FILLER=/^(?:매일|매주|매월|평일|마다|오전|오후|아침|점심|저녁|밤|새벽|반|새로운|새|최신|관련|관한|대한|대해|정보|소식|뉴스|기사|자료|내용|함께|그리고|및|등|것|좀|꼭|주요|모든|각종|원문|직원|기업|회사|채용공고|공고|이상|이하|지원|자격|마감일|정리|요약|비교|목록|내가|나의|내|좋아하는|주기적|공식|변화|확인되는)$/;
const VERB=/(?:줘|주세요|해|해서|하고|하면|하는|한|할|보고|봐|찾아|알려|모아|보내|싶어|싶다|있는|되는|된|위해|위한|제외|빼고|말고)$/;
// Rule-based search phrase: the subject words, without schedule, verbs, conditions or exclusions.
export function extractQuery(prompt,{scope='',exclusions=''}={}){
  const skip=new Set([...splitList(scope),...splitList(exclusions)].flatMap(s=>s.split(/\s+/)));
  const words=[];
  for(const raw of prompt.split(/[\s,.!?·'"“”‘’()]+/)){
    if(!raw||/\d/.test(raw)&&/[시분명일월년]/.test(raw)||/^[일월화수목금토]요일/.test(raw))continue;
    const stripped=/^[A-Za-z0-9.+-]+$/.test(raw)?raw:raw.replace(PARTICLE,'');
    const word=stripped.length>=2?stripped:raw;
    if(word.length<2||FILLER.test(word)||VERB.test(word)||skip.has(word)||skip.has(word.replace(/성$/,'')))continue;
    if(!words.includes(word))words.push(word);
  }
  return words.slice(0,3).join(' ');
}
export function analyzeRequest(input){
  const prompt=input.trim();
  const day=weekdays.findIndex(d=>new RegExp(`${d}요일`).test(prompt));
  const frequency=/매월/.test(prompt)?'monthly':/평일/.test(prompt)?'weekdays':/매주/.test(prompt)||day>=0?'weekly':'daily';
  const {hour,minute}=parseTime(prompt);
  const purpose=(prompt.match(/([^.,!?\n]{2,40}?)\s*(?:을|를)\s*위해/)||[])[1]?.trim()||'';
  const size=prompt.match(/(?:직원|임직원)?\s*(\d+)\s*명\s*이상/);
  const scope=[/수도권/.test(prompt)?'수도권':'',/신입/.test(prompt)?'신입':'',size?`직원 ${size[1]}명 이상`:''].filter(Boolean).join(' · ');
  const exclusions=EXCLUDE_WORDS.filter(w=>new RegExp(`${w}[^.!?\\n]{0,14}(?:제외|빼고|말고)`).test(prompt)).join(', ');
  const query=extractQuery(prompt,{scope,exclusions});
  const jobs=/채용|공고|구인|인턴|취업|일자리/.test(prompt);
  const sources=jobs?['jobs']:['news','web'];
  if(/논문|연구|arxiv|paper/i.test(prompt))sources.push('arxiv');
  if(/논문|학술|전문\s?자료|보고서|통계/.test(prompt))sources.push('paper');
  if(/후기|블로그|리뷰|여행|맛집/.test(prompt))sources.push('blog');
  if(/공시|DART|사업보고서/i.test(prompt))sources.push('dart');
  const feeds=OFFICIAL_FEEDS.filter(f=>f.re.test(prompt)).map(f=>f.url);
  return {id:'',title:query?`${query.split(' ').slice(0,2).join(' ')} 비서`:'나만의 정보 비서',prompt,purpose,query,scope,keywords:'',synonyms:'',exclusions,sources:[...new Set(sources)],feeds,strict:false,frequency,day:day<0?1:day,time:`${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`,format:/비교/.test(prompt)?'compare':/목록|리스트/.test(prompt)?'list':'brief',enabled:true};
}
// Only the parts of a schedule the user actually wrote; defaults are not "said".
export function promptSchedule(prompt){
  const freq=FREQ_RE.test(prompt),time=parseTime(prompt).said;
  if(!freq&&!time)return null;
  const r=analyzeRequest(prompt);
  return {frequency:freq?r.frequency:null,day:r.day,time:time?r.time:null};
}
// The original wording is kept verbatim, so an edited schedule can contradict it.
export function scheduleDrift(request){
  const s=promptSchedule(request.prompt||'');if(!s)return null;
  const sameFreq=!s.frequency||s.frequency===request.frequency&&(s.frequency!=='weekly'||s.day===Number(request.day));
  const sameTime=!s.time||s.time===request.time;
  return sameFreq&&sameTime?null:[s.frequency&&frequencyLabel(s),s.time].filter(Boolean).join(' ');
}
// Where a word appears in text, or -1. Latin words must stand alone ("RAG" is not in "storage", "UX" not in "Linux");
// Korean words take particles ("에이전트를"), so they match inside words.
// ponytail: endings only (-s/-es, and -ic/-ing/-ed for words of 5+ letters, so "agent" finds "agentic" but "rag" not "raging"); a stemmer lifts that.
export function findWord(text,word){
  const t=String(text||'').toLocaleLowerCase(),w=String(word||'').trim().toLocaleLowerCase();
  if(!w)return -1;
  if(!/^[a-z0-9][a-z0-9.+#-]*$/.test(w))return t.indexOf(w);
  const m=new RegExp(`(^|[^a-z0-9])${w.replace(/[.+]/g,'\\$&')}(?:e?s${w.length>=5?'|ic|ing|ed':''})?(?![a-z0-9])`).exec(t);
  return m?m.index+m[1].length:-1;
}
const CONDITION_ALIASES={수도권:['수도권','서울','경기','인천'],신입:['신입','경력무관','경력 무관','관계없음']};
// Text evidence only: a condition is "met" when the item's own wording or fields contain it (or a listed alias).
// Anything else is "unknown", never assumed to qualify.
export function checkConditions(item,request){
  const text=[item.title,item.summary,...Object.entries(item.fields||{}).map(([k,v])=>`${k}: ${v}`)].filter(Boolean).join(' ');
  return splitList(request?.scope).map(condition=>{
    let at=-1;
    const needle=(CONDITION_ALIASES[condition]||[condition]).find(n=>(at=findWord(text,n))>=0);
    if(!needle)return {condition,status:'unknown'};
    const from=Math.max(0,at-28),to=at+needle.length+28;
    return {condition,status:'met',evidence:`${from?'…':''}${text.slice(from,to).trim()}${to<text.length?'…':''}`};
  });
}
export const excludedBy=(item,request)=>splitList(request.exclusions).find(word=>findWord(`${item.title} ${item.summary}`,word)>=0);
const frequencyLabel=request=>({daily:'매일',weekdays:'평일마다',weekly:`매주 ${weekdays[request.day??1]}요일`,monthly:'매월 1일'})[request.frequency]||'매일';
export function scheduleLabel(request){
  return `${frequencyLabel(request)} ${request.time||'08:00'}`;
}
export function nextDelivery(request,now=Date.now()){
  if(!request.enabled)return null;
  const local=new Date(now+KST);const [hour,minute]=(request.time||'08:00').split(':').map(Number);
  if(!Number.isInteger(hour)||hour<0||hour>23||!Number.isInteger(minute)||minute<0||minute>59)return null;
  for(let offset=0;offset<63;offset++){
    const candidate=new Date(Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate()+offset,hour,minute));
    const day=candidate.getUTCDay();const time=candidate.getTime()-KST;
    if(time<=now)continue;
    if(request.frequency==='weekdays'&&(day===0||day===6))continue;
    if(request.frequency==='weekly'&&day!==Number(request.day??1))continue;
    if(request.frequency==='monthly'&&candidate.getUTCDate()!==1)continue;
    return time;
  }
  return null;
}
export function activeAssistants(state,plan='demo'){
  const eligible=plan==='free'?state.assistants.slice(0,3):state.assistants;
  return eligible.filter(request=>request.enabled);
}
export function validateRequest(request){
  if(!request.prompt.trim()||request.prompt.trim().length<8)return '찾을 정보와 목적을 조금 더 자세히 적어 주세요.';
  if(!request.title.trim())return '비서 이름을 입력해 주세요.';
  if(!request.query.trim()&&!request.feeds.length)return '비서가 검색할 말을 적거나 살펴볼 사이트 주소를 넣어 주세요.';
  if(!request.sources.length&&!request.feeds.length)return '찾아볼 곳을 하나 이상 골라 주세요.';
  if(request.feeds.some(url=>!/^https?:\/\/\S+$/.test(url)))return '사이트 주소는 http:// 또는 https://로 시작해야 해요.';
  if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(request.time))return '올바른 시간을 선택해 주세요.';
  if(!['daily','weekdays','weekly','monthly'].includes(request.frequency))return '전달 주기를 선택해 주세요.';
  return null;
}

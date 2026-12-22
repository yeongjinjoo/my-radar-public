import { REQUEST_EXAMPLES, analyzeRequest, scheduleLabel, activeAssistants, validateRequest } from './assistants.mjs';
import { renderManager, renderRequestDialog, nextLabel, formatLabel, scheduleNote, driftNote, sourceChips } from './request-ui.mjs';
import { STORAGE_KEY, effectivePlan, trialDaysLeft, startTrial, monthKey, summarizeActivity } from './engine.mjs';

const PATHS = {
  feed:'<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h8M8 17h4"/>',
  radar:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="m12 12 7-7"/><circle cx="12" cy="12" r="1"/>',
  bookmark:'<path d="M6 4h12v17l-6-4-6 4z"/>',
  report:'<path d="M5 20V4h14v16zM9 15v2M12 11v6M15 8v9"/>',
  settings:'<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3" fill="var(--paper,#fff)"/><circle cx="15" cy="17" r="3" fill="var(--paper,#fff)"/>',
  bell:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
  arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>',
  chevron:'<path d="m9 5 7 7-7 7"/>',
  down:'<path d="m6 9 6 6 6-6"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  check:'<path d="m5 12 4 4L19 6"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  search:'<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
  spark:'<path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4z"/>',
  external:'<path d="M14 3h7v7m0-7L10 14M10 5H4v15h15v-6"/>',
  shield:'<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z"/><path d="m8 12 3 3 5-6"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v.1"/>',
  thumbup:'<path d="M8 21H4V10h4m0 11h10l3-10a2 2 0 0 0-2-2h-6l1-6h-3L8 10z"/>',
  thumbdown:'<path d="M8 3H4v11h4M8 3h10l3 10a2 2 0 0 1-2 2h-6l1 6h-3l-3-7z"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  download:'<path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/>',
  leaf:'<path d="M20 3C8 3 3 8 5 15s15 5 15-12ZM5 20l10-10"/>'
};
const I = (name, extra = '') => `<svg class="icon ${extra}" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name] || PATHS.radar}</svg>`;
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
// This browser keeps the profile, trial, saved items and activity. Requests, deliveries and item ratings live on the server (ratings are also kept here to draw the buttons).
const defaults = () => ({ name:'', onboarded:false, assistants:[], saved:[], feedback:{}, plan:'demo', trialStartedAt:null, notificationChoice:'preview', settings:{push:true,quiet:true}, activity:[], pendingImport:[] });
function loadState() {
  const base = defaults();
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!raw || typeof raw !== 'object') return base;
    base.name = typeof raw.name==='string' ? raw.name.slice(0,24) : '';
    base.onboarded = raw.onboarded===true;
    base.plan = ['demo','trial','free','plus'].includes(raw.plan) ? raw.plan : 'demo';
    base.trialStartedAt = Number.isFinite(raw.trialStartedAt) && raw.trialStartedAt>0 ? raw.trialStartedAt : null;
    base.notificationChoice = raw.notificationChoice==='browser' ? 'browser' : 'preview';
    for (const key of ['push','quiet']) if (typeof raw.settings?.[key]==='boolean') base.settings[key] = raw.settings[key];
    base.activity = Array.isArray(raw.activity) ? raw.activity.filter(e=>e && Number.isFinite(e.at) && typeof e.type==='string').slice(-2000) : [];
    base.feedback = raw.feedback && typeof raw.feedback==='object' && !Array.isArray(raw.feedback) ? Object.fromEntries(Object.entries(raw.feedback).filter(([,v])=>['up','down'].includes(v))) : {};
    base.saved = Array.isArray(raw.saved) ? raw.saved.filter(s=>s && typeof s.key==='string' && typeof s.title==='string' && /^https?:\/\//.test(s.url)).slice(0,200) : [];
    // The v1 prototype kept requests in the browser; the user's own ones move to the server once.
    const old = Array.isArray(raw.pendingImport) ? raw.pendingImport : raw.onboarded && Array.isArray(raw.assistants) ? raw.assistants : [];
    base.pendingImport = old.filter(r=>r && typeof r.prompt==='string').slice(0,30);
    return base;
  } catch { return base; }
}
let state=loadState();
let view=['feed','radars','saved','report','settings'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'feed';
let filter=new URLSearchParams(location.search).get('request')||'all', reportMode='actual';
let onboarding=null, toastTimer=null, installPrompt=null, storageWarned=false, impressionObserver=null, requestDraft=null;
const server={ me:null, deliveries:[], stats:[], error:'', loading:true };
const busy={};
const plan=()=>effectivePlan(state);
const activeRequests=()=>activeAssistants(state,plan());
const requestById=id=>state.assistants.find(r=>r.id===id);
const deliveriesFor=id=>server.deliveries.filter(d=>d.requestId===id);
const findItem=key=>server.deliveries.flatMap(d=>d.items).find(i=>i.key===key);
const labels={feed:'내 브리핑',radars:'내 정보 비서',saved:'저장한 자료',report:'월간 리포트',settings:'알림 및 설정'};
const navIcons={feed:'feed',radars:'radar',saved:'bookmark',report:'report',settings:'settings'};
const kst=(value,options)=>new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',...options}).format(new Date(value));
const dateLabel=()=>kst(Date.now(),{month:'long',day:'numeric',weekday:'long'});
const monthLabel=()=>kst(Date.now(),{month:'long'});
const formatDate=value=>value&&Number.isFinite(Date.parse(value))?kst(value,{year:'numeric',month:'2-digit',day:'2-digit'}).replace(/\s/g,'').replace(/\.$/,''):'게시일 미표기';
const timeLabel=value=>kst(value,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
function toast(message) { const el=document.getElementById('toast'); el.textContent=message;el.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('show'),3800); }
function persist() { try { localStorage.setItem(STORAGE_KEY,JSON.stringify({...state,assistants:undefined})); } catch { if(!storageWarned){storageWarned=true;toast('브라우저 저장 공간을 사용할 수 없어 이번 방문 동안만 유지됩니다.');} } }
function track(type,extra={}) { state.activity.push({type,at:Date.now(),...extra});state.activity=state.activity.slice(-2000);persist(); }
async function api(path,{method='GET',body}={}) {
  const response=await fetch(path,{method,headers:body?{'Content-Type':'application/json'}:{},body:body&&JSON.stringify(body),credentials:'same-origin'});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||'서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  return data;
}
const pick=(source,keys)=>Object.fromEntries(keys.filter(k=>source[k]!==undefined).map(k=>[k,source[k]]));
async function boot() {
  try {
    server.me=await api('/api/me');
    Object.assign(state.settings,server.me.settings||{});
    state.assistants=await api('/api/requests');
    if(state.pendingImport.length){
      if(!state.assistants.length)for(const old of state.pendingImport){try{state.assistants.push(await api('/api/requests',{method:'POST',body:{...analyzeRequest(old.prompt),...pick(old,['title','purpose','scope','keywords','exclusions','frequency','day','time','format','enabled'])}}));}catch{}}
      state.pendingImport=[];persist();
    }
    server.deliveries=await api('/api/deliveries');
    server.stats=await api('/api/stats').catch(()=>[]);
    server.error='';
  } catch(error) { server.error=error.message; }
  server.loading=false;render();
}
async function refreshDeliveries(){ if(!server.me)return; try{server.deliveries=await api('/api/deliveries');server.stats=await api('/api/stats').catch(()=>server.stats);render();}catch{} }
// Server-side numbers for the last 30 days: did deliveries run, and how were their items rated.
function qualityCard(){
  const rows=server.stats.map(s=>({...s,title:requestById(s.id)?.title})).filter(s=>s.title);
  return `<section class="settings-card quality-card"><h2>비서별 품질</h2><p>최근 30일 · 서버 기록 기준</p>${rows.length?`<ul class="quality-list">${rows.map(s=>{const rated=s.up+s.down;return `<li><strong>${esc(s.title)}</strong><span>전달 ${s.runs}회${s.failed?` · 실패 ${s.failed}회`:' · 실패 없음'} · 자료 ${s.items}건</span><span>${rated?`유용해요 ${s.up} · 덜 필요해요 ${s.down} · 평가한 자료 중 유용 ${Math.round(s.up/rated*100)}%`:'아직 평가한 자료가 없어요'}</span></li>`;}).join('')}</ul>`:'<p class="sub-caption" style="margin-top:25px">비서가 자료를 전달하면 여기에 쌓여요.</p>'}</section>`;
}
function navButton(id,mobile=false) { return `<button class="${mobile?'':'nav-item '}${view===id?'active':''}" data-action="navigate" data-id="${id}" ${view===id?'aria-current="page"':''}>${I(navIcons[id])}<span>${mobile ? ({feed:'브리핑',radars:'내 비서',saved:'저장',report:'리포트',settings:'설정'})[id] : labels[id]}</span>${!mobile && id==='radars'?`<span class="count">${activeRequests().length}</span>`:''}</button>`; }
function trialCard() {
  const p=plan();
  return `<div class="trial-card"><div class="tiny-tag">${I('spark')} MY RADAR PLUS</div><h3>${p==='trial'?`편안한 일상, ${trialDaysLeft(state)}일 더`:p==='plus'?'Plus를 체험하고 있어요':p==='free'?'조금 더 가벼운 정보 생활':'월 990원, 나만의 정보 비서'}</h3><p>${p==='trial'?'30일 무료체험 중 · 결제 예약 없음':p==='plus'?'선택 체험 · 실제 청구 없음':'매번 묻지 않아도, 내 기준대로.'}</p><button class="btn" data-action="${!state.onboarded?'onboarding':'plans'}">${!state.onboarded?'Plus 30일 무료로 시작':p==='trial'?'내 이용 플랜 보기':'이용 플랜 보기'} ${I('arrow')}</button>${!state.onboarded?'<p style="text-align:center;margin-top:8px;font-size:9px">카드 등록 없이 · 자동결제 없이</p>':''}</div>`;
}
function render() {
  if(state.plan==='trial' && plan()==='free'){state.plan='free';track('trial_expired');}
  if(filter!=='all'&&!server.loading&&!requestById(filter))filter='all';
  document.title=`${labels[view]} · My Radar`;
  document.getElementById('app').innerHTML=`<div class="shell"><aside class="sidebar"><a href="#feed" class="brand"><img src="/icon.svg" alt="">My Radar<small>β</small></a><p class="brand-caption">YOUR PERSONAL ASSISTANT.</p><div class="nav-label">MY WORKSPACE</div><nav class="nav-list" aria-label="주 메뉴">${Object.keys(labels).map(id=>navButton(id)).join('')}</nav><div class="sidebar-bottom">${trialCard()}<div class="side-foot"><span></span> 필요한 정보, 먼저 찾아오는 비서</div></div></aside><div class="workspace"><header class="topbar"><div class="breadcrumb">내 워크스페이스 ${I('chevron')} <strong>${labels[view]}</strong></div><a href="#feed" class="brand mobile-brand"><img src="/icon.svg" alt="">My Radar<small>β</small></a><div class="top-actions"><button class="sample-pill" data-action="about">BETA · 안내</button><button class="icon-button" data-action="preview-push" aria-label="최근 브리핑 알림 미리보기">${I('bell')}</button><button class="profile-button" data-action="${state.onboarded?'profile':'onboarding'}"><span class="avatar">${esc((state.name||'나').slice(0,1))}</span><span>${esc(state.name||'게스트')} 님</span>${I('down')}</button></div></header><main class="main-wrap" id="main" tabindex="-1">${server.error?`<div class="server-error" role="alert">${I('info')}<span>${esc(server.error)} 요청과 브리핑은 서버에 저장돼요. 서버(node server.mjs)가 켜져 있는지 확인해 주세요.</span><button class="btn secondary small" data-action="retry">다시 연결</button></div>`:''}${view==='feed'?renderFeed():view==='radars'?renderManager(state,plan(),I,esc,server.me?.sources):view==='saved'?renderSaved():view==='report'?renderReport():renderSettings()}<footer class="app-footer"><span>© ${new Date().getFullYear()} My Radar · 당신의 관심을 대신합니다.</span><button data-action="about">베타 안내 · 데이터와 개인정보</button><span>Less information, more relevance.</span></footer></main></div><nav class="mobile-nav" aria-label="모바일 주 메뉴">${Object.keys(labels).map(id=>navButton(id,true)).join('')}</nav></div>`;
  if(impressionObserver)impressionObserver.disconnect();
  if(view==='feed' && 'IntersectionObserver' in window){
    impressionObserver=new IntersectionObserver(entries=>{
      for(const entry of entries)if(entry.isIntersecting){
        const {articleId,requestId}=entry.target.dataset;
        if(!state.activity.some(e=>e.type==='feed_impression'&&e.articleId===articleId&&monthKey(e.at)===monthKey()))track('feed_impression',{articleId,entity:requestId});
        impressionObserver.unobserve(entry.target);
      }
    },{threshold:.25});
    document.querySelectorAll('[data-article-id]').forEach(el=>impressionObserver.observe(el));
  }
}

function renderFeed() {
  const requests=activeRequests(), chosen=filter!=='all'&&requestById(filter);
  const body=server.loading?'<div class="empty">비서들의 브리핑을 불러오는 중이에요…</div>':!state.assistants.length?firstEmpty():chosen?requestDetail(chosen):requests.length?requests.map(requestSection).join(''):'<div class="empty"><h3>모든 비서가 쉬는 중이에요.</h3><p>내 정보 비서에서 다시 켤 수 있어요.</p></div>';
  return `<div class="page-grid"><section class="primary">${state.assistants.length?'':`<div class="intro assistant-intro"><div class="intro-top"><span class="eyebrow">A PERSONAL ASSISTANT. FOR YOUR CURIOSITY.</span><span class="date-label">${dateLabel()}</span></div><h1>찾아보는 일은 맡기고,<br><span class="green">당신의 하루를 보내세요.</span></h1><p>알고 싶은 무엇이든, 당신의 기준과 주기에 맞게.<br>매번 묻지 않아도 원문과 근거를 챙겨 먼저 전해드려요.</p></div>`}<section class="request-composer"><div class="composer-heading">${I('spark')}<strong>어떤 정보를 대신 찾아드릴까요?</strong></div><textarea id="quick-request" rows="2" maxlength="1500" aria-label="비서에게 맡길 정보 요청" placeholder="무엇이든 평소 말하듯. 예: 매주 금요일, 우리 경쟁사들의 새 기능 발표를 비교해 줘."></textarea><div class="composer-bottom"><span>정해진 분류는 없어요. 기준은 언제나 당신.</span><button class="btn" data-action="quick-request">비서에게 맡기기 ${I('arrow')}</button></div></section>${state.assistants.length?'':`<div class="request-suggestions feed-suggestions">${REQUEST_EXAMPLES.filter(t=>t.id!=='custom').map(t=>`<button data-action="request-template" data-id="${t.id}">${I(t.icon)}${t.name}</button>`).join('')}</div>`}${state.assistants.length?`<div class="filter-row" role="group" aria-label="브리핑 필터"><button class="filter ${filter==='all'?'active':''}" data-action="filter" data-id="all" aria-pressed="${filter==='all'}">모든 비서</button>${requests.map(r=>`<button class="filter ${filter===r.id?'active':''}" data-action="filter" data-id="${esc(r.id)}" aria-pressed="${filter===r.id}">${esc(r.title)}</button>`).join('')}</div>`:''}${body}<div class="sample-note">${I('info')}<span>각 자료의 제목과 요약은 자료원의 원문 그대로이며 AI 요약이 아닙니다. 조건 확인은 자료 속 문구 일치이고, 판단은 원문에서 직접 해 주세요. 이미 보낸 자료는 다시 보내지 않습니다.</span></div>${!state.onboarded?`<button class="btn full" style="margin-top:15px" data-action="onboarding">내 비서와 시작하기 · 30일 무료 ${I('arrow')}</button>`:''}</section>${renderRail()}</div>`;
}
function firstEmpty(){return `<section class="empty request-empty">${I('spark')}<h3>첫 번째 비서에게 관심사를 맡겨보세요.</h3><p>AI 연구, 원하는 조건의 채용, 경쟁사 발표, 좋아하는 사람의 소식까지.<br>위에 평소 말하듯 적으면, 저장하는 즉시 실제로 찾아봐요.</p><button class="btn secondary" data-action="new-request">내 비서 만들기 ${I('arrow')}</button></section>`;}
const runButton=request=>`<button class="btn secondary small" data-action="run-request" data-id="${esc(request.id)}" ${busy[request.id]?'disabled':''}>${busy[request.id]?'찾는 중…':'지금 받아보기'}</button>`;
function requestSection(request){
  const latest=deliveriesFor(request.id)[0];
  return `<section class="request-section"><div class="request-section-head"><div><h2>${esc(request.title)}</h2><p>${I('clock')} ${scheduleLabel(request)} · 다음 ${nextLabel(request)}</p></div><div class="button-row">${runButton(request)}<button class="text-button" data-action="filter" data-id="${esc(request.id)}">전체 보기 ${I('arrow')}</button></div></div>${busy[request.id]?'<p class="sub-caption">자료원을 찾아보는 중이에요…</p>':latest?deliveryBlock(latest,request,3):'<p class="sub-caption">아직 첫 전달 전이에요. ‘지금 받아보기’를 누르면 바로 찾아봐요.</p>'}</section>`;
}
function requestDetail(request){
  const list=deliveriesFor(request.id).slice(0,10);
  return `<div class="request-context"><strong>처음 맡긴 요청</strong><p>${esc(request.prompt)}</p>${request.purpose?`<p class="request-purpose"><strong>목적</strong>${esc(request.purpose)}</p>`:''}<span>${I('clock')} ${scheduleLabel(request)} · ${formatLabel(request.format)} · 다음 ${nextLabel(request)}</span>${driftNote(request,I,esc)}${request.query?`<div class="request-constraint">${I('search')} 검색 · ${esc(request.query)}</div>`:''}${request.scope?`<div class="request-constraint">${I('check')} 필수 조건 · ${esc(request.scope)}${request.strict?' · 근거 확인된 자료만':''}</div>`:''}${sourceChips(request,server.me?.sources,esc)}<div class="button-row" style="margin-top:12px">${runButton(request)}<button class="btn ghost small" data-action="edit-request" data-id="${esc(request.id)}">요청 수정</button></div></div>${busy[request.id]?'<p class="sub-caption">자료원을 찾아보는 중이에요…</p>':''}${list.length?list.map(d=>deliveryBlock(d,request)).join(''):`<section class="empty request-empty">${I('shield')}<h3>아직 받은 브리핑이 없어요.</h3><p>다음 전달은 ${nextLabel(request)}이에요. 지금 받아보기를 누르면 바로 찾아봐요.</p></section>`}`;
}
function deliveryBlock(d,request,limit=Infinity){
  const items=d.items.slice(0,limit),more=d.items.length-items.length;
  const body=!d.items.length?`<p class="sub-caption">${d.status==='failed'?'자료원에 연결하지 못했어요. 다음 전달 때 다시 찾아볼게요.':'새로 찾은 자료가 없어요. 이미 보낸 자료는 다시 보내지 않고, 억지로 채우지 않았어요.'}</p>`:request.format==='compare'?comparisonTable(items,request):request.format==='list'?`<div class="request-result-list">${items.map(i=>itemRow(i,request)).join('')}</div>`:items.map(i=>itemCard(i,request)).join('');
  const fix=suggestFix(d,request), errors=fix?d.errors.filter(e=>!e.suggest):d.errors; // the suggestion card already says what that notice says
  return `<div class="delivery"><div class="delivery-meta"><span class="delivery-kind ${d.manual?'':'scheduled'}">${d.manual?'직접 요청':'정기 전달'}</span>${timeLabel(d.createdAt)} · ${countLabel(d.items)}</div>${errors.length?`<p class="delivery-errors">${I('info')}<span>확인하지 못한 곳 · ${errors.map(e=>`${esc(e.source)}: ${esc(e.error)}`).join(' / ')}</span></p>`:''}${fix}${body}${more>0?`<button class="text-button" data-action="filter" data-id="${esc(request.id)}">외 ${more}건 더 보기 ${I('arrow')}</button>`:''}</div>`;
}
// Nothing passed the filter, but one word less would have: offer that as a single tap. Hidden once the request already has that query.
function suggestFix(d,request){const s=!d.items.length&&d.errors.map(e=>e.suggest).find(s=>s&&s.query!==request.query);return s?`<div class="suggest-fix"><p>‘${esc(s.drop)}’${/[가-힣]$/.test(s.drop)&&(s.drop.charCodeAt(s.drop.length-1)-0xAC00)%28?'을':'를'} 빼면 맞는 자료가 ${s.count}건 있어요.</p><button class="btn secondary small" data-action="apply-suggest" data-id="${esc(request.id)}" data-query="${esc(s.query)}" ${busy[request.id]?'disabled':''}>‘${esc(s.drop)}’ 빼고 다시 찾기</button></div>`:'';}
const itemLink=(item,request,inner,cls='item-title')=>`<a class="${cls}" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer" data-source-id="${esc(item.key)}" data-request-id="${esc(request.id)}">${inner}</a>`;
// A delivered item that came back with a different title or fields: say what changed, old value struck through.
const changeTag=item=>`${item.changes?.length?'<span class="change-tag">내용 바뀜</span>':''}${item.lowSource?'<span class="via-tag">덜 필요하다고 한 출처</span>':''}`;
// A DART correction is a separate filing; the server links it to the filing it corrects when that is unambiguous.
const correctsLink=item=>item.corrects?`<p class="corrects">정정 공시 · <a href="${esc(item.corrects.url)}" target="_blank" rel="noopener noreferrer">원래 공시(${formatDate(item.corrects.published)}) 보기</a></p>`:'';
const changeList=changes=>changes?.length?`<ul class="change-list" aria-label="바뀐 내용">${changes.map(c=>`<li><strong>${esc(c.field)}</strong>${c.from?`<s>${esc(c.from)}</s> → `:'새로 표시 · '}${esc(c.to)}</li>`).join('')}</ul>`:'';
const countLabel=items=>{const changed=items.filter(i=>i.changes?.length).length,added=items.length-changed;return [added?`새 자료 ${added}건`:'',changed?`바뀐 자료 ${changed}건`:''].filter(Boolean).join(' · ')||'새 자료 0건';};
const fieldChips=fields=>fields&&Object.keys(fields).length?`<div class="field-chips">${Object.entries(fields).map(([k,v])=>`<span><small>${esc(k)}</small>${esc(v)}</span>`).join('')}</div>`:'';
function saveButton(item,request){const saved=state.saved.some(s=>s.key===item.key);return `<button class="icon-button ${saved?'saved':''}" data-action="save-item" data-key="${esc(item.key)}" data-request-id="${esc(request.id)}" aria-label="${saved?'저장 취소':'자료 저장'}: ${esc(item.title)}" aria-pressed="${saved}">${I('bookmark')}</button>`;}
function itemCard(item,request){
  return `<article class="news-card" data-article-id="${esc(item.key)}" data-request-id="${esc(request.id)}"><div class="card-top"><span class="entity-name">${esc(item.sourceName)}</span><span class="dot-sep">·</span><time>${formatDate(item.published)}</time>${item.via?`<span class="via-tag">${esc(item.via)}</span>`:''}${changeTag(item)}${conditionBadge(item.checks)}${saveButton(item,request)}</div>${itemLink(item,request,`<h3>${esc(item.title)} ${I('external')}</h3>`)}${changeList(item.changes)}${correctsLink(item)}${item.summary?`<p class="news-summary">${esc(item.summary)}</p>`:''}${fieldChips(item.fields)}${conditionList(item.checks)}<div class="card-footer"><div class="source-meta">${I('shield')} 원문에서 직접 확인하세요 · 수집 ${timeLabel(item.collectedAt)}</div><div class="feedback-buttons">${feedbackButtons(item.key)}</div></div></article>`;
}
function itemRow(item,request){return `<article data-article-id="${esc(item.key)}" data-request-id="${esc(request.id)}"><span class="result-kind">${esc(item.sourceName)}</span>${changeTag(item)}${conditionBadge(item.checks)}${itemLink(item,request,`<h3>${esc(item.title)} ${I('external')}</h3>`)}${changeList(item.changes)}${correctsLink(item)}${fieldChips(item.fields)}${conditionList(item.checks)}<div class="source-meta">${I('shield')} 게시 ${formatDate(item.published)}${item.via?` · ${esc(item.via)}`:''}</div></article>`;}
function comparisonTable(items,request){return `<div class="comparison-wrap"><table class="brief-table"><thead><tr><th>자료</th><th>출처 · 게시일</th><th>조건 확인</th><th>원문</th></tr></thead><tbody>${items.map(item=>`<tr data-article-id="${esc(item.key)}" data-request-id="${esc(request.id)}"><td><strong>${esc(item.title)}</strong>${changeTag(item)}${changeList(item.changes)}${correctsLink(item)}${item.summary?`<p>${esc(item.summary.slice(0,160))}${item.summary.length>160?'…':''}</p>`:''}</td><td>${esc(item.sourceName)}<br>${formatDate(item.published)}</td><td>${conditionBadge(item.checks)||'-'}</td><td>${itemLink(item,request,`열기 ${I('external')}`,'')}</td></tr>`).join('')}</tbody></table></div>`;}
// Per-condition evidence: "met" only when the item's own text or fields contain the condition.
function conditionBadge(checks){
  if(!checks?.length)return '';
  const unknown=checks.filter(c=>c.status!=='met').length;
  return unknown?`<span class="importance">${I('info')} 조건 ${checks.length}개 중 ${unknown}개 확인 불가</span>`:`<span class="importance ok">${I('check')} 조건 ${checks.length}개 근거 있음</span>`;
}
function conditionList(checks){return checks?.length?`<ul class="condition-list" aria-label="필수 조건 확인">${checks.map(c=>`<li class="${c.status==='met'?'met':'unknown'}">${I(c.status==='met'?'check':'info')}<strong>${esc(c.condition)}</strong><span>${c.status==='met'?`근거 문구 ${esc(c.evidence)}`:'자료에서 확인할 수 없음 · 충족으로 처리하지 않음'}</span></li>`).join('')}</ul>`:'';}
function feedbackButtons(key){return [['up','thumbup','유용해요'],['down','thumbdown','덜 필요해요']].map(([value,icon,label])=>`<button class="feedback-btn ${state.feedback[key]===value?'selected':''}" data-action="feedback" data-key="${esc(key)}" data-value="${value}" aria-pressed="${state.feedback[key]===value}">${I(icon)}${label}</button>`).join('');}
function renderRail() {
  const requests=activeRequests(), pushOn=state.notificationChoice==='browser';
  return `<aside class="right-rail" aria-label="내 비서와 전달 일정"><section class="rail-panel"><div class="rail-header"><h2>나만의 정보 비서</h2><span class="status-text">${requests.length}개의 요청</span></div><div class="radar-graphic" aria-hidden="true"><div class="radar-circles"><span class="radar-cross"></span><span class="radar-cross horizontal"></span><span class="radar-sweep"></span><span class="radar-center"></span><span class="radar-point"></span></div></div><p class="radar-caption">당신이 정한 기준을 기억해요.</p><div class="schedule-list">${requests.slice(0,5).map(r=>`<button class="schedule-item" data-action="filter" data-id="${esc(r.id)}"><span class="schedule-dot"></span><div><strong>${esc(r.title)}</strong><small>다음 ${nextLabel(r)}</small></div>${I('chevron')}</button>`).join('')}</div><div class="rail-footer"><span>서버가 정해진 시간에 찾아요</span><button data-action="navigate" data-id="radars">관리 ${I('arrow')}</button></div></section><section class="push-panel"><div class="tiny-tag">${I('bell')} YOUR ASSISTANT HAS AN UPDATE.</div><h3>묻지 않아도,<br>먼저 찾아오는 정보.</h3><p>새 자료가 있을 때만 알려드려요.<br>밤 10시부터 아침 8시까지는 조용히.</p><button class="btn ${pushOn?'ghost':'secondary'} small" data-action="enable-push">${pushOn?'이 기기 알림 켜짐 · 테스트':'이 기기 알림 켜기'} ${I('arrow')}</button></section><section class="personal-promise"><span class="eyebrow">A LITTLE PRICE. MORE OF YOUR TIME.</span><h3>천 원보다 적은 돈으로,<br>나만의 정보 비서를.</h3><p>Plus 월 990원 예정<br>30일 무료 · 카드 없이 · 자동결제 없이</p><button class="text-button" data-action="${state.onboarded?'plans':'onboarding'}">${state.onboarded?'플랜 살펴보기':'내 비서와 시작하기'} ${I('arrow')}</button></section></aside>`;
}

function header(eyebrow,title,description,action='') { return `<div class="view-header"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><p>${description}</p></div>${action}</div>`; }
function renderSaved() {
  return `${header('KEEP A LITTLE INSPIRATION.','다시 보고 싶은 자료',`${state.saved.length}개의 자료를 저장했어요. 이 브라우저에 보관돼요.`)}<div style="max-width:830px">${state.saved.length?state.saved.map(s=>`<article class="news-card"><div class="card-top"><span class="entity-name">${esc(s.sourceName)}</span><span class="dot-sep">·</span><time>${formatDate(s.published)}</time><span class="via-tag">${esc(s.requestTitle||'')}</span><button class="icon-button saved" data-action="unsave" data-key="${esc(s.key)}" aria-label="저장 취소: ${esc(s.title)}">${I('bookmark')}</button></div><a class="item-title" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" data-source-id="${esc(s.key)}"><h3>${esc(s.title)} ${I('external')}</h3></a>${s.summary?`<p class="news-summary">${esc(s.summary)}</p>`:''}</article>`).join(''):`<div class="empty">${I('bookmark')}<h3>오래 기억하고 싶은 자료가 있나요?</h3><p>브리핑 카드의 북마크를 누르면 여기에 모아둘게요.</p><button class="btn secondary" data-action="navigate" data-id="feed">브리핑 보기 ${I('arrow')}</button></div>`}</div>`;
}
function renderReport() {
  const actual=summarizeActivity(state.activity), sample=reportMode==='sample';
  const month=server.deliveries.filter(d=>monthKey(d.createdAt)===monthKey());
  const perRequest=state.assistants.map(r=>[r.title,month.filter(d=>d.requestId===r.id).reduce((n,d)=>n+d.items.length,0)]).filter(([,n])=>n).sort((a,b)=>b[1]-a[1]);
  const data=sample?{delivered:47,sources:12,useful:9,saved:8,top:[['AI 연구 비서',14],['채용 스카우트',11],['경쟁사 비서',7]],perRequest:[['AI 연구 비서',31],['채용 스카우트',22],['경쟁사 비서',12]]}:{...actual,top:actual.topEntities.map(([id,n])=>[requestById(id)?.title||'삭제한 비서',n]),perRequest};
  const bars=(rows,emptyText)=>rows.length?rows.slice(0,4).map(([label,count])=>`<div class="bar-row"><span>${esc(label)}</span><div class="bar-track"><span style="width:${Math.max(6,count/rows[0][1]*100)}%"></span></div><strong>${count}</strong></div>`).join(''):`<p class="sub-caption" style="margin-top:25px">${emptyText}</p>`;
  return `${header('YOUR MONTH, IN SIGNALS.',`${monthLabel()}의 레이더 리포트`,'비서들이 찾아온 자료와, 당신이 실제로 살펴본 자료를 돌아봐요.',`<div class="tab-group" role="group" aria-label="리포트 데이터"><button class="${!sample?'active':''}" data-action="report-mode" data-id="actual" aria-pressed="${!sample}">내 기록</button><button class="${sample?'active':''}" data-action="report-mode" data-id="sample" aria-pressed="${sample}">월간 예시</button></div>`)}<div class="wide-note">${sample?'디자인 확인용 가상 리포트입니다. 아래 수치는 실제 기록이 아닙니다.':'비서별 새 자료는 서버의 전달 기록, 나머지는 이 브라우저의 이번 달 활동입니다.'}</div><section class="report-hero"><div class="eyebrow">MY RADAR · MONTHLY VALUE REPORT</div><h2>당신이 일상에 집중하는 동안,<br>관심 있는 세상은 놓치지 않도록.</h2><p>이번 달 ${data.delivered}개의 자료를 만났고, ${data.sources}개를 원문으로 확인했어요.</p></section><div class="report-stats">${[['화면에서 만난 자료',data.delivered,'화면에 표시된 고유 자료'],['원문으로 확인',data.sources,'원문 링크를 연 고유 자료'],['유용했어요',data.useful,'유용하다고 평가한 자료'],['저장한 자료',data.saved,'이번 달 저장한 고유 자료']].map(([label,value,note])=>`<div class="report-stat"><span>${label}</span><strong>${value}<small>건</small></strong><p>${sample?'가상 예시 데이터':note}</p></div>`).join('')}</div><div class="report-bottom"><section class="settings-card"><h2>비서별 새 자료</h2><p>이번 달 전달된 새 자료 수</p>${bars(data.perRequest,'비서가 자료를 전달하면 여기에 쌓여요.')}</section><section class="settings-card"><h2>원문을 가장 자주 연 비서</h2><p>원문 링크를 연 횟수</p>${bars(data.top,'자료의 원문을 열면 여기에 정리해 드려요.')}</section></div>${sample?'':qualityCard()}<div class="report-offer"><div><h3>다음 달에도, 가벼운 정보 생활.</h3><p>Plus 월 990원 예정 · 결제를 선택하지 않으면 Free로 전환됩니다.<br>현재 베타에서는 실제 결제가 발생하지 않습니다.</p></div><div class="button-row"><button class="btn" data-action="plans">Plus 알아보기 ${I('arrow')}</button><button class="btn ghost" data-action="free-confirm">Free로 계속 이용</button></div></div>`;
}
function renderSettings(){
  const p=plan(), status=server.me?.sources||{};
  const sourceRows=[['네이버 검색 API','naver','뉴스 · 웹문서 · 블로그. 없으면 뉴스만 Google 뉴스로 찾아요.'],['고용24 채용정보 API','work24','채용공고 검색'],['OpenDART 공시검색 API','dart','기업 공시 검색. 검색할 말의 회사 이름으로 찾아요(네이버·naver·엘지전자처럼 달라도 돼요).']];
  return `${header('YOUR RHYTHM. YOUR RULES.','비서도, 내 생활의 속도에 맞게','전달 일정은 비서마다 다르게, 알림은 내 생활에 맞게 정하세요.')}<div class="settings-grid"><div><section class="settings-card"><h2>전달 일정</h2><p>각 비서는 정해진 시간에 서버에서 자료를 찾고, 처음 보는 자료만 전달해요.</p>${state.assistants.map(r=>`<div class="setting-row"><div><h3>${esc(r.title)}</h3><p>${scheduleLabel(r)} · ${formatLabel(r.format)} · 다음 ${nextLabel(r)}</p></div><button class="btn secondary" data-action="edit-request" data-id="${esc(r.id)}">변경</button></div>`).join('')||'<p class="sub-caption">아직 비서가 없어요.</p>'}</section><section class="settings-card"><h2>새 브리핑 알림</h2><div class="setting-row"><div><h3>새 자료가 있을 때 알림</h3><p>정기 전달에 새 자료가 있을 때만 이 기기로 알려드려요.</p></div>${toggle('push','새 자료 알림')}</div><div class="setting-row"><div><h3>밤에는 쉬어가기</h3><p>오후 10시 – 오전 8시에는 알림 없이 브리핑만 쌓아둬요.</p></div>${toggle('quiet','야간 방해 금지')}</div><div class="button-row" style="margin-top:20px"><button class="btn secondary" data-action="enable-push">${I('bell')}${state.notificationChoice==='browser'?'기기 알림 테스트':'이 기기 알림 켜기'}</button><button class="btn ghost" data-action="preview-push">앱에서 미리보기</button></div><p class="sub-caption">기기 알림은 HTTPS 주소(또는 localhost)에서만 켤 수 있어요.</p></section><details class="settings-card more-options"><summary>자료원 연결 상태 <span>운영자용</span></summary><p>운영자가 서버에 넣는 키입니다. 연결되지 않은 자료원은 결과 없이 ‘확인하지 못한 곳’으로 표시돼요.</p>${sourceRows.map(([name,key,note])=>`<div class="setting-row"><div><h3>${name}</h3><p>${note}</p></div><span class="source-chip ${status[key]?'':'off'}">${status[key]?'연결됨':'준비 중'}</span></div>`).join('')}<p class="sub-caption">arXiv 논문과 공식 발표 RSS는 키 없이 동작해요.</p></details></div><div><section class="settings-card"><h2>나의 이용 플랜</h2><div class="plan-status"><strong>${p==='trial'?'PLUS':p.toUpperCase()}</strong><span>${p==='trial'?'30일 무료체험':p==='plus'?'선택 체험 · 청구 없음':p==='free'?'무료 플랜':'시작 전'}</span></div>${p==='trial'?`<p class="sub-caption">${trialDaysLeft(state)}일 남음 · 종료 후 자동 Free 전환</p>`:''}<p class="sub-caption">원하는 정보를 맡긴 순간부터 30일.<br>카드 등록도, 자동결제도 없어요.</p><button class="btn secondary full" style="margin-top:17px" data-action="${state.onboarded?'plans':'onboarding'}">${state.onboarded?'이용 플랜 관리':'내 비서와 시작하기'}</button></section><section class="settings-card"><h2>프로필과 데이터</h2><p>로그인 없이 이 브라우저의 익명 계정으로 저장돼요. 다른 기기와는 아직 연결되지 않습니다.</p><div class="button-row" style="margin-top:15px"><button class="btn secondary" data-action="profile">프로필 수정</button><button class="btn ghost" data-action="install">${I('download')}앱 설치</button></div><button class="danger-link" data-action="reset-confirm">내 비서와 기록 모두 삭제</button></section></div></div>`;
}
function toggle(key,label) {return `<button class="toggle ${state.settings[key]?'on':''}" role="switch" aria-checked="${state.settings[key]}" aria-label="${label}" data-action="toggle-setting" data-id="${key}"></button>`;}

const modal=document.getElementById('modal');
function showModal(title,body){modal.innerHTML=`<div class="modal-head"><h2 id="modal-title">${title}</h2><button class="icon-button" data-action="close" aria-label="닫기">${I('close')}</button></div><div class="modal-body">${body}</div>`;modal.setAttribute('aria-labelledby','modal-title');if(!modal.open)modal.showModal();document.body.classList.add('no-scroll');}
function closeModal(){modal.close();}
const formError=(id,message)=>{const el=document.getElementById(id);if(el)el.textContent=message;else toast(message);};
modal.addEventListener('close',()=>document.body.classList.remove('no-scroll'));
modal.addEventListener('click',e=>{const r=modal.getBoundingClientRect();if(e.target===modal&&(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom))closeModal();});

function openOnboarding(){onboarding={step:1,name:state.name,request:REQUEST_EXAMPLES[0].prompt,notification:'preview'};renderOnboarding();}
function renderOnboarding(){
  const o=onboarding;
  const body=o.step===1?`<div class="eyebrow">STEP 01 · 나만의 시작</div><h3>천 원보다 적은 돈으로,<br>나만의 정보 비서를.</h3><p>어떻게 불러드리면 좋을까요?<br>베타에서는 로그인 대신 이 브라우저의 익명 계정을 써요.</p><label class="form-label" for="profile-name">이름 또는 닉네임</label><input class="form-input" id="profile-name" placeholder="예: 레이더" maxlength="24" value="${esc(o.name)}" autocomplete="nickname"><p class="sub-caption">이름은 이 브라우저에만 저장됩니다. 비밀번호나 결제 정보는 필요 없어요.</p>`:o.step===2?`<div class="eyebrow">STEP 02 · 첫 번째 요청</div><h3>첫 비서에게 무엇을 맡길까요?</h3><p>목적과 조건, 받고 싶은 주기를 자유롭게 적어주세요. 정해진 분류는 없어요.</p><label class="form-label" for="onboard-request">알아봐 주었으면 하는 정보</label><textarea class="form-input request-textarea" id="onboard-request" maxlength="1500">${esc(o.request)}</textarea><p class="sub-caption">시작하면 비서가 바로 한 번 찾아보고, 그다음부터는 정한 주기에 맞춰 전해드려요.<br>검색할 말·찾아볼 곳·조건은 ‘내 정보 비서’에서 고칠 수 있어요.</p>`:`<div class="eyebrow">STEP 03 · 알림 준비</div><h3>새 자료가 생기면,<br>먼저 알려드릴까요?</h3><p>알림 방식을 선택하면 비서가 일을 시작합니다.<br>이때부터 Plus 30일 체험이 시작돼요.</p><button class="notification-option ${o.notification==='preview'?'selected':''}" data-action="onboard-notification" data-id="preview">${I('feed')}<div><h4>앱에서 확인할게요</h4><p>알림 권한 없이, 앱을 열었을 때 브리핑을 확인합니다.</p></div>${o.notification==='preview'?I('check'):''}</button><button class="notification-option ${o.notification==='browser'?'selected':''}" data-action="onboard-notification" data-id="browser">${I('bell')}<div><h4>이 기기로 알림 받기</h4><p>정기 전달에 새 자료가 있으면 이 기기로 알림을 보냅니다.<br>밤 10시부터 아침 8시까지는 보내지 않아요.</p></div>${o.notification==='browser'?I('check'):''}</button><div class="trust-list"><span>${I('check')} 카드 등록 없음</span><span>${I('check')} 자동결제 없음</span><span>${I('check')} 종료 후 Free</span></div>`;
  showModal('내 비서와 시작하기',`<div class="steps" aria-label="${o.step}/3단계">${[1,2,3].map(n=>`<span class="${n<=o.step?'done':''}"></span>`).join('')}</div>${body}<p class="form-error" id="onboard-error" role="alert"></p><div class="modal-actions">${o.step>1?'<button class="btn ghost" data-action="onboard-back">이전</button>':''}<button class="btn" data-action="onboard-next">${o.step===3?'내 비서 시작하기':'다음'} ${I('arrow')}</button></div>`);
}
async function advanceOnboarding(){
  const o=onboarding;
  if(o.step===1){o.name=document.getElementById('profile-name').value.trim();if(!o.name){formError('onboard-error','이름 또는 닉네임을 입력해 주세요.');document.getElementById('profile-name').focus();return;}}
  if(o.step===2){o.request=document.getElementById('onboard-request').value.trim();if(o.request.length<8){formError('onboard-error','원하는 정보를 조금 더 자세히 적어 주세요.');return;}}
  if(o.step<3){o.step++;renderOnboarding();return;}
  const button=modal.querySelector('[data-action="onboard-next"]');button.disabled=true;
  // Ask for permission while the click still counts as a user gesture; subscribe after the request exists.
  if(o.notification==='browser'&&!(await askPermission())){button.disabled=false;formError('onboard-error','기기 알림을 사용할 수 없어요. ‘앱에서 확인할게요’를 선택해 주세요.');return;}
  let created;
  try{created=await api('/api/requests',{method:'POST',body:await api('/api/interpret',{method:'POST',body:{prompt:o.request}})});}
  catch(error){button.disabled=false;formError('onboard-error',error.message);return;}
  state.assistants.push(created);
  state=startTrial(state,o.name,o.notification);
  if(o.notification==='browser'&&!(await subscribePush()))state.notificationChoice='preview';
  track('signup_demo');track('request_created',{count:1});track('trial_started',{mode:state.notificationChoice});
  closeModal();filter=created.id;navigate('feed');toast('첫 비서가 바로 찾아보고 있어요. Plus 30일 체험을 시작합니다.');
  runRequest(created.id);
}
function openRequest(prompt=''){requestDraft={prompt,id:''};showModal('내 정보 비서 만들기',renderRequestDialog(requestDraft,1,I,esc,server.me?.sources));}
async function analyzeDraft(prompt){
  if(prompt.length<8){formError('request-error','원하는 정보를 조금 더 자세히 적어 주세요.');return;}
  try{requestDraft={...await api('/api/interpret',{method:'POST',body:{prompt}}),id:requestDraft?.id||''};showModal('내 비서의 기준',renderRequestDialog(requestDraft,2,I,esc,server.me?.sources));}
  catch(error){formError('request-error',error.message);}
}
function readRequestForm(){
  const value=id=>document.getElementById(id).value.trim();
  return {...requestDraft,title:value('request-name'),purpose:value('request-purpose'),query:value('request-query'),synonyms:value('request-synonyms'),sources:[...document.querySelectorAll('[name="request-source"]:checked')].map(input=>input.value),feeds:document.getElementById('request-feeds').value.split('\n').map(s=>s.trim()).filter(Boolean),keywords:value('request-keywords'),scope:value('request-scope'),strict:document.getElementById('request-strict').checked,exclusions:value('request-exclude'),frequency:value('request-frequency'),day:Number(value('request-day')),time:value('request-time'),format:value('request-format')};
}
async function runRequest(id){
  if(busy[id])return;
  busy[id]=true;render();
  try{const delivery=await api(`/api/requests/${encodeURIComponent(id)}/run`,{method:'POST',body:{}});if(delivery){server.deliveries.unshift(delivery);track('manual_run',{requestId:id,count:delivery.items.length});toast(delivery.items.length?`${countLabel(delivery.items)}을 찾았어요.`:'새로 찾은 자료가 없어요.');}}
  catch(error){toast(error.message);}
  busy[id]=false;render();
}
const urlKey=key=>Uint8Array.from(atob(key.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
async function askPermission(){
  if(!('Notification' in window)||!('serviceWorker' in navigator)||!('PushManager' in window)||!window.isSecureContext){toast('이 브라우저나 주소에서는 기기 알림을 쓸 수 없어요. HTTPS 주소에서 열어 주세요.');return false;}
  try{const permission=await Notification.requestPermission();track('push_permission',{result:permission});return permission==='granted';}catch{return false;}
}
async function subscribePush(){
  try{
    const reg=await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;
    const subscription=await reg.pushManager.getSubscription()||await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlKey(server.me.vapidPublicKey)});
    await api('/api/push',{method:'POST',body:subscription.toJSON()});
    state.notificationChoice='browser';persist();return true;
  }catch(error){toast(`기기 알림을 연결하지 못했어요. ${error.message||''}`);return false;}
}
async function enablePush(){
  if(!(await askPermission())){toast('알림 권한이 허용되지 않았어요. 브라우저 설정에서 바꿀 수 있어요.');return;}
  if(!(await subscribePush()))return;
  const {sent}=await api('/api/push/test',{method:'POST',body:{}}).catch(()=>({sent:0}));
  track('push_test',{sent});render();toast(sent?'이 기기로 테스트 알림을 보냈어요.':'알림 서버에 전달하지 못했어요. 잠시 후 다시 시도해 주세요.');
}
function showPlans(){showModal('나에게 맞는 정보 생활',`<div class="eyebrow">LESS EFFORT. SAME TRUST.</div><h3>정보의 정확함은 그대로.<br>찾는 수고는 더 가볍게.</h3><p>현재 화면은 플랜 선택 체험입니다. 실제 결제는 이루어지지 않습니다.</p><div class="plan-grid"><section class="plan-box"><div class="tiny-tag">FREE</div><div class="price">0원<small> / 언제나</small></div><ul><li>정보 비서 3개</li><li>정기 브리핑과 원문</li><li>조건별 근거 표시</li><li>기본 알림 설정</li></ul><button class="btn secondary" data-action="free-confirm">Free로 계속 이용</button></section><section class="plan-box plus"><div class="tiny-tag">${I('spark')} PLUS</div><div class="price">990원<small> / 월 · 예정</small></div><ul><li>더 많은 맞춤 정보 비서</li><li>더 많은 자료원과 사이트</li><li>근거 확인된 자료만 받기</li><li>상세 월간 가치 리포트</li></ul><button class="btn" data-action="${!state.onboarded?'onboarding':'plus-demo'}">${!state.onboarded?'30일 무료체험 시작':'Plus 선택 체험'}</button></section></div><p class="sub-caption">무료체험 종료 후 결제를 선택하지 않으면 Free로 바뀝니다. Free는 먼저 만든 3개의 비서를 쓰고 나머지 요청은 보관합니다.</p>`);}
function freeConfirm(){showModal('Free로 계속 이용하기',`<h3>무료로도, 중요한 변화를 함께.</h3><p>먼저 만든 3개의 비서를 유지합니다. 나머지 요청은 삭제하지 않고 보관해요.</p><div class="wide-note" style="margin-top:20px">활성 비서: ${state.assistants.slice(0,3).map(r=>esc(r.title)).join(', ')||'아직 없음'}</div><p>플랜 상태만 변경됩니다. 실제 구독이나 결제는 없습니다.</p><div class="modal-actions"><button class="btn ghost" data-action="close">돌아가기</button><button class="btn" data-action="set-free">Free로 전환</button></div>`);}
function showAbout(){showModal('My Radar · 베타 안내',`<div class="privacy-body"><div class="eyebrow">YOUR NEEDS COME FIRST.</div><h3>정보의 기준은,<br>언제나 당신입니다.</h3><p>My Radar는 사용자가 맡긴 목적과 조건을 기억하고, 정한 주기마다 먼저 자료를 찾아 전하는 개인 정보 비서입니다. 정해진 분류 없이 무엇이든 맡길 수 있어요.</p><p><strong>지금 실제로 동작하는 것</strong><br>요청 정리(검색할 말·찾아볼 곳·조건·제외·주기), 서버의 정기 수집, 처음 보는 자료만 전달, 원문 링크·게시일·수집 시각, 조건별 근거 문구, 새 자료가 있을 때의 기기 알림.</p><p><strong>자료원</strong><br>뉴스(네이버 검색, 키가 없으면 Google 뉴스 경유 링크), 웹문서·블로그(네이버 검색), 국내 논문(OpenAlex), 해외 논문(arXiv), 채용공고(고용24), 기업 공시(OpenDART), 기업 공식 발표 RSS와 직접 넣은 사이트.</p><p><strong>아직의 한계</strong><br>요청 정리는 운영자가 AI 키를 연결하면 Claude가, 아니면 규칙이 합니다. 조건 확인은 자료 속 문구 일치이고, 요약·번역 없이 원문 일부를 그대로 보여줍니다. 로그인 없이 이 브라우저의 익명 계정을 쓰며, 실제 결제는 없습니다.</p><p><strong>내 데이터</strong><br>요청, 전달 기록, 자료 평가(유용해요·덜 필요해요), 알림 구독은 서버에 저장됩니다. 닉네임, 저장한 자료, 활동 기록은 이 브라우저에만 저장됩니다. 검색할 말은 자료를 찾기 위해 해당 자료원(네이버·Google·OpenAlex·arXiv·고용24·OpenDART)에 전송됩니다. AI 키가 연결되어 있으면 요청 문장은 정리를 위해 Anthropic Claude로 전송됩니다. 요청에 비밀번호나 민감한 개인정보를 넣지 마세요.</p><div class="modal-actions"><button class="btn" data-action="close">확인했어요</button></div></div>`);}
function showPush(){
  const d=server.deliveries.find(x=>x.items.length),request=d&&requestById(d.requestId);
  if(!request){toast('아직 전달된 자료가 없어요. 비서의 ‘지금 받아보기’를 눌러 보세요.');return;}
  track('push_preview',{requestId:request.id});
  document.getElementById('notification-preview').innerHTML=`<section class="push-preview" aria-label="알림 미리보기"><div class="notify-brand"><img src="/icon.svg" alt=""> MY RADAR <span>· 미리보기</span><button class="icon-button" aria-label="알림 닫기" data-action="dismiss-push">${I('close')}</button></div><h3>${esc(request.title)} · 새 자료 ${d.items.length}건</h3><p><strong>${esc(d.items[0].title)}</strong><br>${esc(d.items[0].sourceName)} · ${formatDate(d.items[0].published)}</p><div class="button-row"><button class="btn" data-action="push-open" data-id="${esc(request.id)}">브리핑 열기 ${I('arrow')}</button><button class="btn ghost" data-action="dismiss-push">나중에</button></div></section>`;
}
async function saveRequest(){
  const request=readRequestForm(),error=validateRequest(request);
  if(error){formError('request-error',error);return;}
  if(!request.id&&plan()==='free'&&state.assistants.length>=3){showPlans();return;}
  try{
    const saved=request.id?await api(`/api/requests/${encodeURIComponent(request.id)}`,{method:'PUT',body:request}):await api('/api/requests',{method:'POST',body:request});
    state.assistants=request.id?state.assistants.map(r=>r.id===saved.id?saved:r):[...state.assistants,saved];
    track('request_saved',{requestId:saved.id,frequency:saved.frequency,sources:saved.sources.length+saved.feeds.length});
    closeModal();filter=saved.id;navigate('feed');
    toast(request.id?'변경을 저장했어요. 다음 전달부터 적용돼요.':'비서가 바로 찾아보고 있어요.');
    if(!request.id)runRequest(saved.id);
  }catch(e){formError('request-error',e.message);}
}
async function updateRequest(request,changes){
  try{const saved=await api(`/api/requests/${encodeURIComponent(request.id)}`,{method:'PUT',body:{...request,...changes}});state.assistants=state.assistants.map(r=>r.id===saved.id?saved:r);}
  catch(error){toast(error.message);}
  render();
}
function navigate(id){if(!Object.keys(labels).includes(id))return;if(view!==id){history.pushState(null,'',`${location.pathname}#${id}`);view=id;track('screen_open',{screen:view});}render();window.scrollTo({top:0,behavior:'instant'});}
window.addEventListener('hashchange',()=>{const target=location.hash.slice(1);view=Object.keys(labels).includes(target)?target:'feed';track('screen_open',{screen:view});render();window.scrollTo({top:0,behavior:'instant'});});
document.addEventListener('click',async event=>{
  const source=event.target.closest('[data-source-id]');if(source)track('source_open',{articleId:source.dataset.sourceId,entity:source.dataset.requestId});
  if(event.target.closest('.skip-link')){event.preventDefault();document.getElementById('main').focus();return;}
  const button=event.target.closest('[data-action]');if(!button||button.disabled)return;
  const action=button.dataset.action,id=button.dataset.id,key=button.dataset.key;
  if(action==='new-request')openRequest();
  else if(action==='quick-request'){const prompt=document.getElementById('quick-request').value.trim();if(prompt.length<8){toast('어떤 정보를 원하는지 조금 더 자세히 적어 주세요.');return;}requestDraft={prompt,id:''};await analyzeDraft(prompt);}
  else if(action==='request-template')openRequest(REQUEST_EXAMPLES.find(t=>t.id===id)?.prompt||'');
  else if(action==='draft-template')document.getElementById('request-prompt').value=REQUEST_EXAMPLES.find(t=>t.id===id)?.prompt||'';
  else if(action==='analyze-request')await analyzeDraft(document.getElementById('request-prompt').value.trim());
  else if(action==='edit-request'){requestDraft={...requestById(id)};showModal('내 비서의 요청',renderRequestDialog(requestDraft,2,I,esc,server.me?.sources));}
  else if(action==='request-back'){requestDraft=readRequestForm();showModal('내 정보 비서 만들기',renderRequestDialog(requestDraft,1,I,esc,server.me?.sources));}
  else if(action==='save-request'){button.disabled=true;await saveRequest();button.disabled=false;}
  else if(action==='pause-request'){const request=requestById(id);track('request_toggled',{requestId:id,enabled:!request.enabled});await updateRequest(request,{enabled:!request.enabled});}
  else if(action==='run-request')await runRequest(id);
  else if(action==='apply-suggest'){const request=requestById(id);if(request){await updateRequest(request,{query:button.dataset.query});await runRequest(id);}}
  else if(action==='delete-request-confirm'){const request=requestById(id);showModal('이 비서를 삭제할까요?',`<h3>${esc(request.title)}</h3><p>요청과 일정, 이 비서가 받은 브리핑 기록이 서버에서 삭제됩니다. 저장한 자료는 그대로 남습니다.</p><div class="modal-actions"><button class="btn ghost" data-action="close">취소</button><button class="btn" data-action="delete-request" data-id="${esc(id)}">이 비서 삭제</button></div>`);}
  else if(action==='delete-request'){try{await api(`/api/requests/${encodeURIComponent(id)}`,{method:'DELETE',body:{}});state.assistants=state.assistants.filter(r=>r.id!==id);server.deliveries=server.deliveries.filter(d=>d.requestId!==id);track('request_deleted',{requestId:id});closeModal();filter='all';render();toast('비서를 삭제했어요. 저장한 자료는 남아 있어요.');}catch(error){toast(error.message);}}
  else if(action==='navigate')navigate(id);
  else if(action==='close')closeModal();
  else if(action==='retry'){server.loading=true;render();await boot();}
  else if(action==='filter'){filter=id;if(view!=='feed')navigate('feed');else{render();window.scrollTo({top:0,behavior:'instant'});}}
  else if(action==='save-item'){
    const saved=state.saved.some(s=>s.key===key);
    if(saved)state.saved=state.saved.filter(s=>s.key!==key);
    else{const item=findItem(key);if(!item)return;state.saved=[{key,title:item.title,url:item.url,summary:item.summary,sourceName:item.sourceName,published:item.published,requestTitle:requestById(button.dataset.requestId)?.title||'',savedAt:Date.now()},...state.saved].slice(0,200);}
    track(saved?'unsave':'save',{articleId:key});render();toast(saved?'저장을 취소했어요.':'저장한 자료에 담아두었어요.');
  }
  else if(action==='unsave'){state.saved=state.saved.filter(s=>s.key!==key);track('unsave',{articleId:key});render();}
  else if(action==='feedback'){const value=state.feedback[key]===button.dataset.value?null:button.dataset.value;if(value){state.feedback[key]=value;track(`feedback_${value}`,{articleId:key});}else{delete state.feedback[key];persist();}api(`/api/requests/${encodeURIComponent(button.closest('[data-request-id]').dataset.requestId)}/feedback`,{method:'PUT',body:{key,value,source:findItem(key)?.sourceName||''}}).catch(()=>{});button.closest('.feedback-buttons').innerHTML=feedbackButtons(key);toast(!value?'평가를 취소했어요.':value==='up'?'유용했다고 기록했어요.':'덜 필요했다고 기록했어요. 같은 출처가 두 번 쌓이면 뒤쪽에 보여드려요.');}
  else if(action==='onboarding')openOnboarding();
  else if(action==='onboard-next')await advanceOnboarding();
  else if(action==='onboard-back'){onboarding.step--;renderOnboarding();}
  else if(action==='onboard-notification'){onboarding.notification=id;renderOnboarding();}
  else if(action==='plans')showPlans();
  else if(action==='free-confirm')freeConfirm();
  else if(action==='set-free'){state.plan='free';track('plan_free');closeModal();filter='all';render();toast('Free로 전환했어요. 먼저 만든 3개의 비서가 계속 일해요.');}
  else if(action==='plus-demo'){state.plan='plus';track('plan_plus_demo');closeModal();render();toast('Plus 선택을 체험 중입니다. 실제 결제는 발생하지 않았습니다.');}
  else if(action==='report-mode'){reportMode=id;render();}
  else if(action==='toggle-setting'){state.settings[id]=!state.settings[id];track('notification_settings',{setting:id,value:state.settings[id]});render();api('/api/me',{method:'PUT',body:{settings:state.settings}}).catch(error=>toast(error.message));}
  else if(action==='preview-push')showPush();
  else if(action==='dismiss-push')document.getElementById('notification-preview').innerHTML='';
  else if(action==='push-open'){document.getElementById('notification-preview').innerHTML='';filter=id;navigate('feed');}
  else if(action==='enable-push')await enablePush();
  else if(action==='profile')showModal('나의 프로필',`<h3>반가워요, ${esc(state.name||'게스트')} 님.</h3><p>닉네임을 바꿀 수 있어요.</p><label class="form-label" for="edit-name">닉네임</label><input class="form-input" id="edit-name" value="${esc(state.name)}" maxlength="24" autocomplete="nickname"><p class="form-error" id="profile-error" role="alert"></p><div class="modal-actions"><button class="btn" data-action="save-profile">저장하기</button></div>`);
  else if(action==='save-profile'){const name=document.getElementById('edit-name').value.trim();if(!name){formError('profile-error','닉네임을 입력해 주세요.');return;}state.name=name;persist();closeModal();render();toast('닉네임을 저장했어요.');}
  else if(action==='about')showAbout();
  else if(action==='reset-confirm')showModal('내 비서와 기록을 모두 삭제할까요?',`<h3>처음부터 다시 시작하기</h3><p>서버에 저장된 모든 비서와 브리핑 기록, 이 기기의 알림 연결, 그리고 이 브라우저의 닉네임·저장한 자료·평가·활동 기록을 삭제합니다. 되돌릴 수 없습니다.</p><div class="modal-actions"><button class="btn ghost" data-action="close">취소</button><button class="btn" data-action="reset">모두 삭제하기</button></div>`);
  else if(action==='reset'){
    button.disabled=true;
    try{for(const request of state.assistants)await api(`/api/requests/${encodeURIComponent(request.id)}`,{method:'DELETE',body:{}});}catch(error){button.disabled=false;toast(error.message);return;}
    try{await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription().then(s=>s?.unsubscribe());}catch{}
    closeModal();state=defaults();server.deliveries=[];persist();filter='all';reportMode='actual';navigate('feed');toast('모두 삭제했어요.');
  }
  else if(action==='install'){
    if(installPrompt){await installPrompt.prompt();await installPrompt.userChoice;installPrompt=null;}
    else showModal('My Radar를 홈 화면에',`<h3>앱처럼, 더 가까이.</h3><p>브라우저가 설치를 지원하면 아래 방법으로 추가할 수 있어요.</p><div class="info-grid"><div><strong>iPhone · Safari</strong>공유 버튼 → 홈 화면에 추가 (iOS 16.4 이상에서 알림 가능)</div><div><strong>Android · Chrome</strong>브라우저 메뉴 → 앱 설치 또는 홈 화면에 추가</div><div><strong>PC · Chrome / Edge</strong>주소창의 설치 아이콘 또는 브라우저 앱 메뉴</div></div><div class="modal-actions"><button class="btn" data-action="close">확인</button></div>`);
  }
});
document.addEventListener('change',event=>{if(event.target.id==='request-frequency')document.getElementById('request-day-wrap').hidden=event.target.value!=='weekly';if(['request-frequency','request-day','request-time'].includes(event.target.id))document.getElementById('schedule-note').textContent=scheduleNote(readRequestForm());});
document.addEventListener('keydown',event=>{if(event.key==='Enter'&&modal.open){if(event.target.id==='profile-name'){event.preventDefault();advanceOnboarding();}else if(event.target.id==='edit-name'){event.preventDefault();modal.querySelector('[data-action="save-profile"]').click();}}});
window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();installPrompt=event;});
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refreshDeliveries();});
track('session_open');render();boot();

const $ = id => document.getElementById(id);
const family = null;
const host = window.chrome?.webview;
const stations = Object.keys(stationPoints);
const icons = {
  bell:'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4',
  out:'M6 18 18 6M7 6h11v11', swap:'M3 7h17l-4-4M21 17H4l4 4',
  close:'M5 5l14 14M19 5 5 19',search:'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0'
};
document.querySelectorAll('[data-icon]').forEach(el => {
  el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" aria-hidden="true"><path d="' + icons[el.dataset.icon] + '"/></svg>';
});
const day = new Date(koreaNow().slice(0,10) + 'T00:00:00Z');
$('date').min = day.toISOString().slice(0,10);
day.setUTCDate(day.getUTCDate() + (7 - day.getUTCDay()));
$('date').value = day.toISOString().slice(0,10);
const state = {filter:'all', rows:[], mode:'idle', notices:[], timer:null, id:0, seats:new Map(), announced:new Map(), limit:10};
const isActive = () => state.mode === 'running' || state.mode === 'demo';
const fmt = d => d.slice(5,7) + '월 ' + d.slice(8) + '일 ' + '일월화수목금토'[new Date(d).getUTCDay()] + '요일';

const fields = ['from','to'];
const kmLabel = km => km.toFixed(1) + ' km';
const radius = {from:70,to:70};
let pick, draft;

function normalize(input) {
  const name = input.value.replace(/\s/g,'').replace(/역(?=\(|$)/g,'');
  const aliases = {'여수EXPO':'여수엑스포','신경주':'경주','판교':'판교(경기)','진부':'진부(오대산)',
    '김천(구미)':'김천구미','울산(통도사)':'울산','천안아산(온양온천)':'천안아산','판교(성남)':'판교(경기)'};
  return aliases[name.toUpperCase()] || name;
}

const majorStops = ['서울','용산','청량리','수서','광명','대전','동대구','부산','포항','광주송정','목포','강릉','여수엑스포'];
const stationOrder = [...new Set(majorStops.concat([...ktxStops].sort()))].filter(n=>ktxStops.has(n));
const stationList = $('stations');
let stationInput, activeIndex;

function showStations(input, typing=false) {
  stationInput = input;
  activeIndex = -1;
  // 목록을 다시 열 때 기존 선택값은 검색어로 쓰지 않는다.
  const term = typing ? normalize(input) : '';
  const origin = input.id === 'to' ? normalize($('from')) : '';
  const direct = new Set();
  if (ktxStops.has(origin)) {
    for (const {stops} of timetable) {
      if (stops[origin] == null) continue;
      for (const name of Object.keys(stops)) if (stops[name] > stops[origin]) direct.add(name);
    }
  }
  let names = stationOrder.filter(n=>n.startsWith(term));
  if (term && !names.length) names = stationOrder.filter(n=>n.includes(term));
  if (term && !names.length && $('expand').checked) names = stations.filter(n=>n.startsWith(term));
  names.sort((a,b)=> Number(b===term)-Number(a===term) || Number(direct.has(b))-Number(direct.has(a)));
  stationList.innerHTML = names.map((name,i)=>{
    const note = direct.has(name) ? origin+' 출발 직통' : ktxStops.has(name) ? 'KTX 정차역' : '주변 KTX 검색';
    return '<div role="option" aria-selected="false" id="station-'+i+'" data-name="'+name+'">'+name+'<small>'+note+'</small></div>';
  }).join('') || '<p>일치하는 역이 없습니다.</p>';
  stationList.hidden = false;
  stationList.scrollTop = 0;
  input.removeAttribute('aria-activedescendant');
  input.setAttribute('aria-expanded','true');
}

function hideStations() {
  stationList.hidden = true;
  stationInput.removeAttribute('aria-activedescendant');
  stationInput.setAttribute('aria-expanded','false');
}

function chooseStation(option) {
  stationInput.value = option.dataset.name;
  hideStations();
  pick = undefined;
  update();
}

// 항목을 클릭하기 전에 입력창의 blur가 목록을 닫지 않게 한다.
stationList.onmousedown = e => e.preventDefault();
stationList.onclick = e => {
  const option = e.target.closest('[role=option]');
  if (option) chooseStation(option);
};
for (const field of fields) {
  const input = $(field);
  input.onfocus = () => { input.select(); showStations(input); };
  input.onclick = () => {
    if (stationList.hidden || stations.includes(normalize(input))) {
      input.select();
      showStations(input);
    }
  };
  input.oninput = () => showStations(input,true);
  input.onblur = hideStations;
  input.onkeydown = e => {
    if (e.isComposing) return;
    const options = stationList.children;
    if (e.key === 'Escape') hideStations();
    else if (e.key === 'Enter' && !stationList.hidden && options[activeIndex]) chooseStation(options[activeIndex]);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (stationList.hidden) showStations(input);
      if (!options[0]?.dataset.name) return;
      options[activeIndex]?.setAttribute('aria-selected','false');
      activeIndex = e.key === 'ArrowDown' ? (activeIndex+1)%options.length : (activeIndex<=0 ? options.length : activeIndex)-1;
      const next = options[activeIndex];
      next.setAttribute('aria-selected','true');
      input.setAttribute('aria-activedescendant',next.id);
      next.scrollIntoView({block:'nearest'});
    } else {
      if (e.key === 'Enter') hideStations();
      return;
    }
    e.preventDefault();
  };
}

function suggestions(q, result) {
  $('editNearby').hidden = !$('expand').checked;
  if (!q) {
    try { q = readForm(); } catch (error) { $('nearby').textContent = error.message; return; }
  }
  if (!q.expand) {
    $('nearby').textContent = '지정한 두 역만 검색합니다.';
    return;
  }
  result ??= plan(timetable,q);
  $('nearby').textContent = fields.map(field => {
    const list = result.picks[field].filter(name=>result.jobs.some(job=>job[field]===name));
    const names = list.slice(0,3).join(' · ') + (list.length>3 ? ' 외 '+(list.length-3)+'곳' : '');
    const empty = !q.radius[field] ? '지정역만' : '연결되는 대체역 없음';
    return (field==='from'?'출발':'도착') + '  ' + (names || empty);
  }).join('\n');
}

function updateCount({jobs,rows}) {
  $('areaCount').textContent = jobs.length ? jobs.length+'개 구간 · 시간표 '+rows.length+'건' : '연결 가능한 구간이 없습니다.';
  $('applyArea').disabled = !jobs.length;
}

function showChoices() {
  const {lists,picks,jobs,rows} = plan(timetable,draft);
  for (const field of fields) {
    $(field+'Title').textContent = (field==='from'?'출발 · ':'도착 · ') + draft[field];
    $(field+'Radius').value = draft.radius[field];
    $(field+'Choices').innerHTML = lists[field].map(({name,km,count}) =>
      '<label><input type="checkbox" data-side="'+field+'" value="'+name+'" ' +
      (picks[field].includes(name)?'checked':'') + '>'+name+'<span>'+kmLabel(km)+' · '+count+'편</span></label>'
    ).join('') || '<p>'+(draft.radius[field] ? '이 조건의 직통편이 없습니다. 반경이나 시간대를 넓혀 보세요.' : '입력한 역만 조회합니다.')+'</p>';
  }
  updateCount({jobs,rows});
}

for (const field of fields) {
  $(field+'Radius').innerHTML = [0,5,10,20,30,50,70,100].map(d =>
    '<option value="'+d+'">'+(d ? d+' km 이내' : '지정역만')+'</option>').join('');
  $(field+'Radius').onchange = () => {
    draft.radius[field] = Number($(field+'Radius').value);
    if (draft.pick) delete draft.pick[field];
    showChoices();
  };
}
$('editNearby').onclick = () => {
  try { draft = readForm(); }
  catch (error) { $('invalid').textContent=error.message; $('invalid').hidden=false; return; }
  showChoices();
  $('area').showModal();
};
$('area').onchange = e => {
  const field = e.target.dataset.side;
  if (!field) return;
  draft.pick ??= {};
  draft.pick[field] = [...$(field+'Choices').querySelectorAll('input:checked')].map(box=>box.value);
  updateCount(plan(timetable,draft));
};
$('closeArea').onclick = () => $('area').close();
$('recommend').onclick = () => { delete draft.pick; showChoices(); };
$('applyArea').onclick = () => {
  Object.assign(radius,draft.radius);
  pick = draft.pick;
  $('area').close();
  update();
};

function readForm() {
  const from = normalize($('from')), to = normalize($('to'));
  if (!stations.includes(from) || !stations.includes(to)) throw Error('목록에서 역을 선택하세요. 같은 이름은 지역을 구분해 주세요.');
  if (from === to) throw Error('출발역과 도착역을 다르게 정해 주세요.');
  const q = {from,to,date:$('date').value,expand:$('expand').checked,radius:{...radius},pick:pick && {...pick},
    preference:$('preference').value};
  if (!q.expand && (!ktxStops.has(from) || !ktxStops.has(to))) throw Error('KTX 미정차역입니다. 대체역 함께 찾기를 켜 주세요.');
  if (!q.date || q.date < koreaNow().slice(0,10)) throw Error('오늘 이후의 날짜를 선택해 주세요.');
  for (const field of ['earliest','latest','arriveFrom','arriveBy']) {
    if (!$(field).value) throw Error('출발과 도착 시간을 모두 입력해 주세요.');
    q[field] = minutes($(field).value);
  }
  return q;
}

function setStatus(mode,title,note) {
  state.mode = mode;
  document.body.dataset.state = mode;
  $('status').textContent = title;
  $('note').textContent = note;
  $('watchText').textContent = isActive() ? '알림 중지' : mode === 'found' ? '다시 켜기' : (host ? '빈자리 알림 시작' : '모의 알림 시작');
  $('watch').disabled = !isActive() && !state.rows.length && !state.queue.length;
  $('demo').disabled = isActive() || !state.rows.length;
  $('show').hidden = !(mode === 'running');
  family?.status(mode,state.query,title,note);
}

function cancelChoice() {
  clearTimeout(state.choiceTimer);
  state.choiceTimer = null;
}

function reset() {
  cancelChoice();
  clearTimeout(state.timer);
  state.id++;
  state.mode = 'idle';
  state.pending = new Map();
  state.queue = [];
  state.limit = 10;
  $('delivery').textContent = '';
  state.seats.clear();
  $('flash').hidden = true;
  host?.postMessage('stop');
}

function planRoutes(q) {
  const result = plan(timetable,q);
  state.rows = result.rows;
  state.queue = result.jobs;
  state.seats.clear();
  suggestions(q,result);
}

function update() {
  let q;
  try { q = readForm(); }
  catch (error) {
    $('invalid').textContent = error.message;
    $('invalid').hidden = false;
    return false;
  }
  reset();
  $('invalid').hidden = true;
  if (JSON.stringify(q) !== JSON.stringify(state.query)) state.announced.clear();
  state.query = q;
  family?.save({query:q});
  planRoutes(q);
  state.filter = 'all';
  $('tripdate').textContent = fmt(q.date);
  $('route').innerHTML = q.from + '<span>→</span>' + q.to;
  $('route').className = q.from.length + q.to.length > 8 ? 'longRoute' : '';
  $('range').textContent = '출발 ' + clock(q.earliest) + '–' + clock(q.latest) + '　·　도착 ' + clock(q.arriveFrom) + '–' + clock(q.arriveBy);
  const note = q.preference === 'any' ? '첫 빈자리를 찾으면 알림을 보내고 자동으로 멈춥니다.' :
    '선호석은 즉시, 다른 빈자리는 최대 2초 기다린 뒤 알리고 멈춥니다.';
  setStatus('idle','시간표 조회',state.rows.length ? note :
    state.queue.length ? '계획 시간표에는 없지만 가까운 시각의 실제 운행편을 확인할 수 있습니다.' : '시간 범위를 넓히거나 대체역을 포함해 주세요.');
  render();
  return true;
}

function render() {
  const direct = state.rows.filter(r => !r.changes);
  const groups = {all:state.rows, direct, alt:state.rows.filter(r => r.changes)};
  for (const b of $('tabs').querySelectorAll('button')) {
    b.setAttribute('aria-pressed',String(b.dataset.filter === state.filter));
    b.querySelector('span').textContent = groups[b.dataset.filter].length;
  }
  const rows = [...groups[state.filter]];
  const order = $('order').value;
  if (order !== 'original') rows.sort((a,b) => a[order]-b[order]);
  const point = (name,original,t) => '<div><strong>' + clock(t) + (t >= 1440 ? '<sup>+1</sup>' : '') +
    '</strong><span class="' + (name === original ? '' : 'alt') + '">' + name +
    (name === original ? '' : '<em>'+kmLabel(distance(original,name))+'</em>') + '</span></div>';
  $('more').hidden = rows.length <= state.limit;
  $('results').innerHTML = rows.slice(0,state.limit).map(r => {
    const {grade:seat,detail} = state.seats.get(r.key) || {};
    const duration = r.arrive - r.depart;
    const pending = state.mode === 'running' && [...state.pending.values(),...state.queue].some(j => j.from === r.from && j.to === r.to);
    const label = seat ? (seat === '매진' ? '매진' : seat + ' 가능') : (pending ? '확인 대기' : state.mode === 'running' ? '확인 불가' : '미확인');
    const variant = seat ? (seat === '매진' ? 'no' : 'yes') : '';
    return '<article class="card"><div class="kind"><b>' + r.kind + '</b><small>' + String(r.no).padStart(3,'0') +
      '</small></div><div class="journey">' + point(r.from,state.query.from,r.depart) +
      '<div class="duration">' + (duration >= 60 ? Math.floor(duration/60) + '시간 ' : '') + duration%60 + '분<div></div></div>' +
      point(r.to,state.query.to,r.arrive) + '</div><div class="seat ' + variant + '">' +
      (state.mode.startsWith('demo') ? '예시 ' : '') + label +
      (detail ? '<span>'+detail+'</span>' : '') + '</div></article>';
  }).join('') || '<div class="empty">조건에 맞는 직통 열차가 없습니다.</div>';
}

function notify(message) {
  state.notices.unshift({message, time:koreaNow().replace('T',' ')});
  state.notices.length = Math.min(40,state.notices.length);
  if (state.mode !== 'demoFound') family?.save({notices:state.notices.filter(n=>!n.message.startsWith('[체험]'))});
  $('count').textContent = state.notices.length;
  $('count').hidden = false;
  $('flash').hidden = false;
  $('flash').textContent = message;
  host?.postMessage('notice:' + message);
}

function receive(matches,deadline=false) {
  if (!isActive()) return;
  const demo = state.mode === 'demo';
  const announced = demo ? new Map() : state.announced;
  const {preference} = state.query;
  for (const [row,grade,availableSeats] of matches) {
    if (grade === '매진') announced.delete(row.key);
    const choice = grade === '일반실' ? seatChoices(availableSeats,preference)[0] : undefined;
    const detail = choice?.label || (grade !== '매진' && preference !== 'any' ? '위치 미확인' : '');
    state.seats.set(row.key,{row,grade,choice,detail});
  }
  const opening = bestOpening(state.seats,announced,preference);
  // 다른 구간의 선호석은 최대 2초만 기다린다. 조회가 끝나면 즉시 결정한다.
  if (opening && preference !== 'any' && opening.choice?.side !== preference && state.pending.size && !deadline) {
    state.choiceTimer ??= setTimeout(() => receive([],true),2000);
    render();
    return;
  }
  cancelChoice();
  if (opening) {
    const {row,grade,choice,detail} = opening;
    announced.set(row.key,choice?.side || 'any');
    const message = (demo ? '[체험] ' : '') + fmt(row.date) + ' ' + row.from + ' ' + clock(row.depart) +
      ' → ' + row.to + ' ' + clock(row.arrive) + (row.arrive >= 1440 ? ' (다음 날)' : '') +
      ' · KTX ' + row.no + ' ' + grade + ' 예매 가능' + (detail ? ' · '+detail : '');
    // 전송 중 뒤늦게 들어오는 다른 창의 결과도 무시한다.
    clearTimeout(state.timer);
    state.pending.clear();
    host?.postMessage('stop');
    setStatus(demo ? 'demoFound' : 'found',demo ? '알림 체험 완료' : '빈자리 발견 · 조회 멈춤',
      demo ? '예시 좌석입니다. 조건을 바꿔 다시 체험할 수 있습니다.' : '예매를 놓쳤다면 다시 켜세요. 매진 후 재판매되거나 선호석이 새로 확인되면 다시 알립니다.');
    notify(message);
    if (!demo && $('push').checked) {
      $('delivery').textContent = '휴대폰 알림 전송 중';
      host.postMessage('push:' + message);
    }
    state.rows = [row,...state.rows.filter(r => r.key !== row.key)];
    state.filter = 'all';
    $('order').value = 'original';
    window.scrollTo({top:0,behavior:'smooth'});
  }
  render();
}

function fail(message) {
  cancelChoice();
  clearTimeout(state.timer);
  state.pending.clear();
  host?.postMessage('stop');
  state.seats.clear();
  $('flash').hidden = true;
  setStatus('error','조회 중지',message);
  host?.postMessage('notice:조회 중지 · ' + message);
  render();
}

function checkNext() {
  if (state.mode !== 'running') return;
  const q = state.query;
  if (!state.queue.length) planRoutes(q);
  const now = koreaNow();
  if (!state.queue.length || q.date < now.slice(0,10) || (q.earliest <= q.latest && q.date+'T'+clock(q.latest) <= now)) {
    reset();
    state.rows = [];
    setStatus('idle','조회 종료','조건에 맞는 열차가 모두 출발했습니다.');
    render();
    return;
  }
  const batch = state.queue.splice(0,3);
  for (const job of batch) {
    job.id = ++state.id;
    if (q.date === now.slice(0,10)) job.hour = Math.max(job.hour,Number(now.slice(11,13)));
    state.pending.set(job.id, job);
  }
  setStatus('running','빈자리 확인 중',batch.map(j => j.from+' → '+j.to).join(' · '));
  host.postMessage('check:' + JSON.stringify(batch));
  // 가족 모드에서는 실제 조회 창이 열린 시점부터 공용 대기열이 시간을 잰다.
  if (!family) state.timer = setTimeout(() => fail('조회 시간이 초과됐습니다. 연결 상태를 확인해 주세요.'),90000);
  render();
}

function showTopic(topic) {
  $('topic').value = topic;
  const code = new QRCode(0,0);
  code.addData(topic);
  code.make();
  const canvas = $('qr');
  const size = code.getModuleCount();
  canvas.width = canvas.height = (size+8)*4;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle = 'black';
  for (let y=0; y<size; y++) {
    for (let x=0; x<size; x++) {
      if (code.isDark(y,x)) ctx.fillRect((x+4)*4,(y+4)*4,4,4);
    }
  }
  canvas.hidden = false;
}

host?.addEventListener('message', ({data}) => {
  if (data.topic) { showTopic(data.topic); return; }
  if (typeof data.pushed === 'boolean') {
    const msg = data.pushed ? 'ntfy 서버 전송 완료' : '전송 실패 · 네트워크를 확인하세요.';
    $('delivery').textContent = $('receipt').textContent = msg;
    $('test').disabled = false;
    return;
  }
  if (state.mode !== 'running') return;
  if (data.error) { fail(data.error); return; }
  const job = state.pending.get(data.routeId);
  if (!job || !data.page) return;
  const {results,error,finished} = data.page;
  if (error) { fail(job.from+' → '+job.to+' · ' + String(error).slice(0,160)); return; }
  if (!Array.isArray(results)) return;
  const matches = [];
  for (const result of results) {
    const row = checkedRow(job,result,state.query);
    if (!row) continue;
    const existing = state.rows.find(r => r.key === row.key);
    if (existing) Object.assign(existing,{depart:row.depart,arrive:row.arrive});
    else state.rows.push(row);
    matches.push([existing || row,result.seats,result.availableSeats]);
  }
  if (finished) state.pending.delete(job.id);
  receive(matches);
  if (state.mode !== 'running' || !finished) return;
  if (state.pending.size) return;
  clearTimeout(state.timer);
  const delay = state.queue.length ? 15 : 90;
  setStatus('running','빈자리 확인 중',state.seats.size + '건 확인 · ' + delay + '초 후 ' + (state.queue.length ? '다음 구간을 확인합니다.' : '다시 조회합니다.'));
  state.timer = setTimeout(checkNext,delay*1000);
});

$('push').checked = family ? family.profile.push : localStorage.getItem('push') !== 'off';
$('push').onchange = () => {
  if (family) family.save({push:$('push').checked});
  else localStorage.setItem('push',$('push').checked ? 'on' : 'off');
};
$('phone').onclick = () => {
  host?.postMessage('topic');
  $('phoneSetup').showModal();
};
$('topic').onclick = () => $('topic').select();
$('test').disabled = !host;
$('test').onclick = () => {
  $('test').disabled = true;
  $('receipt').textContent = '전송 중';
  host.postMessage('push:[자리봄] 휴대폰 알림 연결 테스트');
};
$('phoneSetup').querySelector('button').onclick = () => $('phoneSetup').close();
$('more').onclick = () => {state.limit += 20; render();};

const preference = family ? family.profile.preference : localStorage.getItem('preference');
$('preference').value = ['window','aisle'].includes(preference) ? preference : 'any';
$('seatHint').hidden = $('preference').value === 'any';
$('preference').onchange = () => {
  if (family) family.save({preference:$('preference').value});
  else localStorage.setItem('preference',$('preference').value);
  $('seatHint').hidden = $('preference').value === 'any';
};
$('compare').onclick = () => {
  $('seatList').value = '';
  $('seatList').oninput();
  $('seatDialog').showModal();
  $('seatList').focus();
};
$('closeSeats').onclick = () => $('seatDialog').close();
$('seatList').oninput = () => {
  const input = $('seatList').value.trim();
  const pref = $('preference').value;
  const choices = seatChoices(input,pref);
  let title = {window:'창가석 우선',aisle:'복도석 우선',any:'입력 순서'}[pref];
  if (input && !choices.length) title = '호차와 빈 좌석 번호만 입력하세요. 예) 5호차 7A 7B';
  else if (choices.length && pref !== 'any' && choices[0].side !== pref) title = '선호 위치가 없어 다른 좌석을 표시합니다.';
  $('seatOrder').textContent = [title,...choices.map(c=>c.label)].join('\n');
};

$('search').onsubmit = e => {e.preventDefault();update();};
$('search').oninput = e => {
  if (fields.includes(e.target.id)) pick = undefined;
  $('invalid').hidden = true;
  if (isActive()) { reset(); setStatus('idle','조회 중지','조건을 변경했습니다. 알림을 다시 시작하세요.'); render(); }
  $('watch').disabled = false;
  suggestions();
};
$('search').onchange = () => { if (!isActive()) update(); };
$('reverse').onclick = () => {
  [$('from').value,$('to').value] = [$('to').value,$('from').value];
  [radius.from,radius.to] = [radius.to,radius.from];
  if (pick) pick = {from:pick.to,to:pick.from};
  update();
};
function toggleWatch() {
  if (isActive()) { reset(); setStatus('idle','알림 중지','자동 조회를 종료했습니다.'); render(); return; }
  if (!update() || !state.queue.length) return;
  if (!host) { $('demo').onclick(); return; }
  state.mode = 'running';
  checkNext();
}
$('watch').onclick = toggleWatch;
$('demo').onclick = () => {
  if (!update() || !state.rows.length) return;
  const sample = state.rows.find(r => r.changes && r.to === state.query.to) || state.rows[0];
  setStatus('demo','알림 체험 중','예시 좌석입니다. 4초 뒤 매진 열차에 빈자리가 생깁니다.');
  receive(state.rows.map(r => [r,'매진']));
  state.timer = setTimeout(() => {
    receive([[sample,'일반실','5호차 7A 7B']]);
  },4000);
};
$('order').onchange = render;
$('tabs').onclick = e => {
  const button = e.target.closest('button');
  if (button) { state.filter = button.dataset.filter; render(); }
};
$('show').onclick = () => host?.postMessage('show');
document.querySelector('.book').onclick = () => {
  if (host) host.postMessage('book');
  else window.open('https://www.korail.com/ticket/search/general','_blank','noopener');
};
$('history').onclick = () => {
  $('entries').replaceChildren();
  for (const entry of state.notices) {
    const p = document.createElement('p');
    const small = document.createElement('small');
    small.textContent = entry.time;
    p.append(small,entry.message);
    $('entries').append(p);
  }
  if (!state.notices.length) $('entries').textContent = '받은 빈자리 알림이 없습니다.';
  $('notifications').showModal();
};
$('notifications').querySelector('button').onclick = () => $('notifications').close();

const times = ['earliest','latest','arriveFrom','arriveBy'];
function loadJourney(q) {
  for (const id of ['from','to','date','preference']) $(id).value=q[id];
  for (const id of times) $(id).value=clock(q[id]);
  $('expand').checked=q.expand;
  $('seatHint').hidden=q.preference==='any';
  Object.assign(radius,q.radius);
  pick=q.pick;
}

function remoteJourney(action,journey) {
  if (action==='read') return;
  if (action==='stop') {
    if (isActive()) toggleWatch();
    return;
  }
  if (!['apply','start'].includes(action) || !journey) throw Error('지원하지 않는 요청입니다.');
  const {from,to,date,expand,preference}=journey;
  const now=koreaNow();
  if (!stations.includes(from) || !stations.includes(to) || from===to ||
      typeof expand!=='boolean' || (!expand && (!ktxStops.has(from) || !ktxStops.has(to))))
    throw Error('출발역과 도착역을 확인하세요.');
  if (typeof date!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,10)!==date || date<now.slice(0,10) ||
      !['any','window','aisle'].includes(preference)) throw Error('탑승일과 좌석 위치를 확인하세요.');
  const q={from,to,date,expand,preference,radius:{...radius}};
  for (const id of times) {
    const value=journey[id];
    if (!Number.isInteger(value) || value<0 || value>=1440) throw Error('시간을 확인하세요.');
    q[id]=value;
  }
  if (state.query.from===from && state.query.to===to) q.pick=pick;
  const restart=state.mode==='running' || action==='start';
  if (restart && !plan(timetable,q,now).jobs.length) throw Error('조회 가능한 열차가 없습니다. 날짜와 시간대를 조정하세요.');
  $('date').min=now.slice(0,10);
  $('area').close();
  if (stationInput) hideStations();
  loadJourney(q);
  family.save({preference});
  if (!update()) throw Error($('invalid').textContent);
  if (restart) { state.mode='running'; checkNext(); }
}

if (family) {
  const profile=family.profile;
  $('switchProfile').hidden=$('remote').hidden=false;
  $('switchProfile').textContent=profile.name+' · 전환';
  $('switchProfile').onclick=family.home;
  $('remote').onclick=family.pair;
  state.notices=profile.notices || [];
  $('count').textContent=state.notices.length;
  $('count').hidden=!state.notices.length;
  if (profile.query) loadJourney({...profile.query,date:profile.query.date<$('date').min ? $('date').min : profile.query.date});
  family.ready(remoteJourney);
}
update();

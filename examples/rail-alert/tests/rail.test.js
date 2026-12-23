const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = name => fs.readFileSync(path.join(__dirname, '../docs', name + '.js'),'utf8');
const rail = ['stations','timetable','rail'].map(source).join('\n');
const {plan,distance,stationPoints,ktxStops,checkedRow,timetable} = vm.runInNewContext(rail + '\n({plan,distance,stationPoints,ktxStops,checkedRow,timetable})');
const now = '2026-12-19T12:30';
const q = {from:'포항',to:'서울',date:'2026-12-20',expand:true,earliest:900,latest:1200,arriveFrom:1020,arriveBy:1380};
const open = {no:214,depart:'16:06',arrive:'17:50',seats:'일반실'};

test('일요일 첫 세 구간과 대체 도착역, 대체역 해제', () => {
  const {rows,jobs} = plan(timetable,q,now);
  assert.deepEqual(Array.from(jobs.slice(0,3), j=>j.from+'/'+j.to), ['포항/서울','경주/서울','동대구/서울']);
  assert.ok(jobs.some(j => j.from === '포항' && j.to === '광명'));
  assert.equal(new Set(rows.map(r=>r.key)).size,rows.length);
  assert.ok(rows.every(r=>r.depart>=900 && r.depart<=1200 && r.arrive>=1020 && r.arrive<=1380));
  const direct = plan(timetable,{...q,expand:false},now).rows;
  assert.ok(direct.length && direct.every(r=>r.from==='포항' && r.to==='서울'));
  assert.equal(plan(timetable,q,'2026-12-20T20:00').rows.length,0);
});

test('KTX 정차역 전체와 일반역·도시철도 기준점 좌표 및 동명이역 구분', () => {
  assert.equal(ktxStops.size,88);
  for (const name of ktxStops) assert.equal(distance(name,name),0);
  for (const point of Object.values(stationPoints)) {
    assert.ok(point[0] > 33 && point[0] < 39 && point[1] > 125 && point[1] < 131);
  }
  assert.ok(distance('시청(서울)','시청(부산)')>300);
  assert.ok(distance('포항','경주')>35 && distance('포항','경주')<36);
  assert.ok(distance('동대입구','서울')<4);
});

test('양쪽이 미정차역인 여정은 정차역 조합만 조회하며 반경과 방향을 지킨다', () => {
  for (const [from,to] of [['강남','서면'],['청주','광주'],['동대입구','부산'],['영덕','서울'],['울진','서울']]) {
    const {rows,jobs,picks} = plan(timetable,{...q,from,to},now);
    assert.ok(rows.length && jobs.length,from+' → '+to);
    assert.ok(picks.from.length<=3 && picks.to.length<=3);
    for(const job of jobs) {
      assert.ok(ktxStops.has(job.from) && ktxStops.has(job.to));
      assert.ok(distance(from,job.from)<=70 && distance(to,job.to)<=70);
      assert.ok(distance(from,job.from)<distance(to,job.from));
      assert.ok(distance(to,job.to)<distance(from,job.to));
    }
  }
});

test('출도착 반경을 따로 변경하고 역을 직접 제외해도 지정역은 유지', () => {
  const within = plan(timetable,{...q,radius:{from:50,to:0}},now);
  assert.ok(within.jobs.some(j=>j.from==='경주'));
  assert.ok(within.jobs.every(j=>j.to==='서울' && distance(j.from,q.from)<=50));
  const only = plan(timetable,{...q,pick:{from:['동대구'],to:[]}},now);
  assert.deepEqual(Array.from(only.jobs,j=>j.from+'/'+j.to),['포항/서울','동대구/서울']);
  assert.ok(only.rows.every(r=>r.to==='서울' && r.from!=='경주'));
});

test('실제 시각과 양쪽 경계, 자정 이후 도착, 미확인 상태 제외', () => {
  const job = {date:q.date,from:'동대구',to:'서울'};
  const verify = (r,query=q) => checkedRow(job,{...open,...r},query,now);
  assert.ok(verify({depart:'15:00',arrive:'17:00'}));
  assert.ok(verify({depart:'20:00',arrive:'23:00'}));
  for (const r of [{depart:'14:59'},{depart:'20:01'},{arrive:'16:59'},{arrive:'23:01'},
    {seats:'예약대기'},{seats:'입석'},{seats:'확인 불가'},{depart:'25:51'},{no:'214'}]) assert.equal(verify(r),undefined);
  assert.equal(checkedRow(job,open,q,q.date+'T16:06'),undefined);
  assert.equal(verify({depart:'23:30',arrive:'00:07'},{...q,latest:1439,arriveBy:60}).arrive,1447);
  assert.equal(verify({no:294,depart:'18:31',arrive:'20:56'}).arrive,1256);
});

// 대시보드가 사용하는 WebView 메시지와 타이머만 대체해 실제 시작·중지 경로를 실행한다.
function app(storage = new Map()) {
  let message;
  let next = 0;
  const posted = [], timers = new Map(), elements = new Map();
  const form = {from:'포항',to:'서울',earliest:'15:00',latest:'20:00',arriveFrom:'17:00',arriveBy:'23:00',order:'original'};
  function get(id) {
    if (!elements.has(id)) elements.set(id, {value:form[id] || '',checked:id==='expand',
      querySelectorAll:()=>[],querySelector:()=>({}),dataset:{},showModal(){},close(){},focus(){}});
    return elements.get(id);
  }
  const webview = {postMessage:m=>posted.push(m),addEventListener:(_,fn)=>{message=fn;}};
  const ctx = vm.createContext({
    window:{chrome:{webview},scrollTo(){}},document:{body:get('body'),getElementById:get,querySelector:get,querySelectorAll:()=>[]},
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}, Date:class extends Date { static now(){ return Date.parse(now+'+09:00'); } },
    setTimeout(fn,ms){timers.set(++next,{fn,ms});return next;},clearTimeout:id=>timers.delete(id)
  });
  vm.runInContext(rail + '\n' + source('main'),ctx);
  const state = vm.runInContext('state',ctx);
  return {state, get, timers, posted,
    toggle:()=>get('watch').onclick(),
    send:(job,results,finished=true)=>message({data:{routeId:job.id,page:{results,finished}}}),
    jobs:()=>Array.from(state.pending.values()),
    pushes:()=>posted.filter(m=>m.startsWith('push:')),
    tick(ms){
      const active=[...timers].filter(([,t])=>t.ms===ms);
      assert.equal(active.length,1);
      const [[id,t]]=active;
      timers.delete(id);
      t.fn();
    }
  };
}

test('역 입력과 반경 변경, 역 선택, 방향 전환이 실제 조회 대기열에 반영된다', () => {
  const a=app();
  a.get('from').value='강남역';
  a.get('to').value='서면역';
  a.get('search').onchange();
  assert.match(a.get('nearby').textContent,/수서/);
  a.get('editNearby').onclick();
  a.get('fromRadius').value='10';
  a.get('fromRadius').onchange();
  a.get('fromChoices').querySelectorAll=()=>[{value:'수서'}];
  a.get('area').onchange({target:{dataset:{side:'from'}}});
  a.get('applyArea').onclick();
  a.toggle();
  assert.ok(a.jobs().length && a.jobs().every(j=>j.from==='수서'));
  a.get('reverse').onclick();
  assert.equal(a.timers.size,0);
  assert.equal(a.state.query.to,'강남');
  assert.equal(a.state.query.radius.to,10);
  assert.ok(a.state.queue.length && a.state.queue.every(j=>j.to==='수서'));
});

test('최초 1건만 알림, 늦은 응답 무시, 재시작, 매진을 거친 동일 열차 재알림', () => {
  const a=app();
  a.toggle();
  const first=a.jobs();
  assert.equal(first.length,3);
  a.send(first[2],[open,{...open,no:216}],false);
  a.send(first[0],[open]);
  assert.equal(a.state.mode,'found');
  assert.equal(a.get('watchText').textContent,'다시 켜기');
  assert.equal(a.timers.size,0);
  assert.equal(a.jobs().length,0);
  assert.equal(a.pushes().length,1);
  assert.match(a.pushes()[0],/동대구 16:06 → 서울 17:50 · KTX 214 일반실/);
  assert.equal(a.posted.filter(m=>m.startsWith('notice:')).length,1);
  a.toggle();
  a.send(first[0],[open]);
  const current=a.jobs()[2];
  a.send(current,[open],false);
  assert.equal(a.state.mode,'running');
  assert.equal(a.pushes().length,1);
  a.send(current,[{...open,seats:'매진'}],false);
  a.send(current,[open]);
  assert.equal(a.pushes().length,2);
  assert.equal(a.state.mode,'found');
});

test('매진이면 다음 묶음과 재조회 예약, 수동 중지로 타이머 해제', () => {
  const a=app();
  a.toggle();
  for (let i=0; i<10; i++) {
    const batch = a.jobs();
    assert.ok(batch.length>0 && batch.length<=3);
    batch.forEach(j=>a.send(j,[{...open,seats:'매진'}]));
    if (a.state.queue.length) a.tick(15000);
    else { a.tick(90000); break; }
  }
  assert.equal(a.jobs()[0].from,'포항');
  assert.equal(a.jobs()[0].to,'서울');
  a.toggle();
  assert.equal(a.timers.size,0);
  assert.equal(a.state.mode,'idle');
  assert.equal(a.pushes().length,0);
});

test('모의 체험과 시간 초과는 빈자리 푸시를 보내지 않는다', () => {
  const a=app();
  a.get('demo').onclick();
  a.tick(4000);
  assert.equal(a.state.mode,'demoFound');
  a.toggle();
  a.tick(90000);
  assert.equal(a.state.mode,'error');
  assert.equal(a.timers.size,0);
  assert.equal(a.pushes().length,0);
});

test('계획 도착 21:01인 294호를 실제 도착 20:56으로 확인하되 희망 시각 밖의 빈자리는 제외', () => {
  const a=app();
  a.get('expand').checked=false;
  a.get('earliest').value='18:30';
  a.get('latest').value='18:32';
  a.get('arriveFrom').value='20:55';
  a.get('arriveBy').value='20:57';
  a.toggle();
  assert.equal(a.state.rows.length,0);
  assert.equal(a.jobs().length,1);
  const result={...open,no:294,depart:'18:31',arrive:'21:01'};
  a.send(a.jobs()[0],[result],false);
  assert.equal(a.pushes().length,0);
  a.send(a.jobs()[0],[{...result,arrive:'20:56'}]);
  assert.equal(a.pushes().length,1);
  assert.match(a.pushes()[0],/포항 18:31 → 서울 20:56/);
});

test('번호가 확인된 일반실만 창가 A·D, 복도 B·C 순으로 찾고, 첫 알림 후 멈춘다', () => {
  for (const [pref,letter,side] of [['window','A','창가석'],['window','D','창가석'],['aisle','B','복도석'],['aisle','C','복도석']]) {
    const a=app();
    a.get('preference').value=pref;
    a.toggle();
    const [first,second,third]=a.jobs();
    a.send(first,[open,{...open,no:216,seats:'특실',availableSeats:'1호차 2'+letter}]);
    assert.equal(a.pushes().length,0);
    const other=pref==='window'?'7B':'7A';
    a.send(second,[{...open,no:218,availableSeats:'3호차 '+other},
      {...open,no:220,availableSeats:'4호차 '+other+', 5호차 8'+letter}],false);
    a.send(third,[open]);
    assert.equal(a.state.mode,'found');
    assert.equal(a.pushes().length,1);
    assert.ok(a.pushes()[0].includes('KTX 220 일반실 예매 가능 · 5호차 8'+letter+' '+side));
    assert.ok(a.get('results').innerHTML.includes('5호차 8'+letter+' '+side));
    assert.equal(a.timers.size,0);
    assert.equal(a.state.announced.size,1);
  }
});

test('위치 미확인은 최대 2초만 기다리고, 재시작 후 같은 열차의 새 선호석은 한 번 알린다', () => {
  const a=app();
  a.get('preference').value='aisle';
  a.toggle();
  const batch=a.jobs();
  a.send(batch[0],[open]);
  a.send(batch[1],[{...open,availableSeats:'4호차 10A'}]);
  assert.equal(a.pushes().length,0);
  a.tick(2000);
  assert.match(a.pushes()[0],/포항 .*위치 미확인/);
  assert.equal(a.timers.size,0);
  const preferred={...open,availableSeats:'04호차 10C'};
  a.send(batch[2],[preferred]);
  assert.equal(a.pushes().length,1);
  a.toggle();
  a.send(a.jobs()[0],[preferred]);
  assert.match(a.pushes()[1],/4호차 10C 복도석/);
  a.toggle();
  a.send(a.jobs()[0],[preferred]);
  assert.equal(a.pushes().length,2);
  assert.equal(a.state.mode,'running');
});

test('선호석이 없어도 조회 완료 시 바로 알리고, 매진으로 돌아가거나 중지하면 후보를 취소한다', () => {
  const a=app();
  a.get('preference').value='window';
  a.get('expand').checked=false;
  a.toggle();
  const [job]=a.jobs();
  a.send(job,[open],false);
  a.send(job,[{...open,seats:'매진'}],false);
  assert.equal(a.timers.size,1);
  a.send(job,[{...open,no:216,availableSeats:'2호차 9C'}]);
  assert.equal(a.timers.size,0);
  assert.match(a.pushes()[0],/216 일반실 예매 가능 · 2호차 9C 복도석/);
  a.toggle();
  a.send(a.jobs()[0],[open],false);
  a.toggle();
  assert.equal(a.timers.size,0);
  assert.equal(a.pushes().length,1);
});

test('특실, 잘못된 번호, 매진이나 다른 문구가 섞인 목록은 위치를 추정하지 않는다', () => {
  for (const r of [{availableSeats:'7A'},{availableSeats:'3호차 0D'},{availableSeats:'1호차 7A 매진'},
    {availableSeats:'5호차 10B 10F'},{availableSeats:'5호차 7A<img>'},{availableSeats:'5호차 7A',seats:'특실'},
    {availableSeats:'5호차 7A',seats:'우등실'}]) {
    const a=app();
    a.get('preference').value='window';
    a.get('expand').checked=false;
    a.toggle();
    a.send(a.jobs()[0],[{...open,...r}]);
    assert.match(a.pushes()[0],/위치 미확인/);
    assert.doesNotMatch(a.get('results').innerHTML,/창가석|복도석|<img/);
  }
});

test('선호 위치 저장, 직접 입력한 여러 호차의 중복 제거와 비교, 모의 알림에는 푸시 없음', () => {
  const storage=new Map();
  let a=app(storage);
  a.get('preference').value='aisle';
  a.get('preference').onchange();
  a=app(storage);
  assert.equal(a.state.query.preference,'aisle');
  assert.equal(a.get('seatHint').hidden,false);
  a.get('compare').onclick();
  a.get('seatList').value='5호차 7A 7b / 6호차 12D, 2C 2C';
  a.get('seatList').oninput();
  assert.equal(a.get('seatOrder').textContent,'복도석 우선\n5호차 7B 복도석\n6호차 2C 복도석\n5호차 7A 창가석\n6호차 12D 창가석');
  a.get('demo').onclick();
  a.tick(4000);
  assert.match(a.get('flash').textContent,/\[체험\].*5호차 7B 복도석/);
  assert.equal(a.pushes().length,0);
  assert.equal(a.state.announced.size,0);
});

test('모의 시간표에서 같은 열차의 명시된 일반실 빈자리만 읽어 알림까지 전달한다', () => {
  const element=(innerText,extra={})=>({innerText,getClientRects:()=>[{}],
    getAttribute:name=>name==='aria-label'?innerText:null,...extra});
  function read(classes,labels=[],disabled=false) {
    const button=element('예매',{disabled});
    const row={querySelector:()=>element('KTX 직통'),querySelectorAll:selector=>
      selector==='ul li'?classes.map(c=>element(c)):selector==='button'?[button]:labels};
    const train={id:'train_00214_16:06_17:50',closest:()=>row,getClientRects:()=>[{}]};
    const document={querySelectorAll:()=>[train]};
    const location={origin:'https://pt.map.naver.com',pathname:'/end-train/test'};
    const script=fs.readFileSync(path.join(__dirname,'row-parser.js'),'utf8');
    return vm.runInNewContext('(function(job){'+script+'return readRows();})({date:"2026-12-20"})',{location,document,window:{}});
  }
  const plain=read(['일반 예매가능','특 매진']);
  assert.equal(plain[0].seats,'일반실');
  assert.equal(plain[0].availableSeats,undefined);
  assert.equal(read(['일반 매진','특 매진'])[0].seats,'매진');
  assert.equal(read(['일반 예매가능 1호차 7A'],[],true).length,0);
  const rows=read(['일반 예매가능 5호차 7A, 7B','특 매진'],[
    element('일반실 5호차 7C 선택 가능',{disabled:true}),
    element('일반실 8호차 4B 선택 가능',{getClientRects:()=>[]}),
    element('일반실 7호차 1B 매진'),element('특실 3호차 8D 예매 가능'),element('일반실 2호차 3D 선택 가능')]);
  assert.equal(rows[0].availableSeats,'5호차 7A, 7B 2호차 3D');
  const a=app();
  a.get('preference').value='aisle';
  a.toggle();
  a.send(a.jobs()[0],rows);
  assert.match(a.pushes()[0],/5호차 7B 복도석/);
});

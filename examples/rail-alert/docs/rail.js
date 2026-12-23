const ktxStops = new Set(timetable.flatMap(t => Object.keys(t.stops)));

function distance(a,b) {
  const [lat1,lon1] = stationPoints[a], [lat2,lon2] = stationPoints[b];
  const rad = Math.PI/180;
  const h = Math.sin((lat1-lat2)*rad/2)**2 +
    Math.cos(lat1*rad)*Math.cos(lat2*rad)*Math.sin((lon1-lon2)*rad/2)**2;
  return 12742 * Math.asin(Math.sqrt(h));
}

function nearby(name, opposite, radius) {
  const options = new Map();
  for (const stop of ktxStops) {
    const km = distance(name,stop);
    if (km <= radius && km < distance(opposite,stop)) options.set(stop,km);
  }
  return options;
}

function minutes(value) {
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

function clock(value) {
  const hour = Math.floor(value / 60) % 24;
  return [hour, value % 60].map(n => String(n).padStart(2, '0')).join(':');
}

function timeFits(value, from, to, margin = 0) {
  if (from <= to) return value >= from - margin && value <= to + margin;
  return value >= from - margin || value <= to + margin;
}

function koreaNow() {
  return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16);
}

function scheduled(trains,q,now,margin,origins,destinations) {
  const weekday = new Date(q.date + 'T00:00:00Z').getUTCDay();
  const rows = [];
  for (const train of trains) {
    for (const from of origins) {
      const start = train.stops[from];
      if (start == null || !timeFits(start % 1440, q.earliest, q.latest, margin)) continue;
      const day = '일월화수목금토'[(weekday + (start >= 1440 ? 6 : 0)) % 7];
      if (train.days !== '매일' && !train.days.includes(day)) continue;
      if (q.date + 'T' + clock(start) <= now) continue;
      for (const to of destinations) {
        const end = train.stops[to];
        if (end == null || end <= start || !timeFits(end % 1440, q.arriveFrom, q.arriveBy, margin)) continue;
        rows.push({
          key: [q.date, train.no, from, to].join('/'), date: q.date, from, to,
          no: train.no, kind: train.kind, depart: start % 1440, arrive: start % 1440 + end - start,
          changes: Number(from !== q.from) + Number(to !== q.to)
        });
      }
    }
  }
  return rows.sort((a,b) => a.changes - b.changes || a.depart - b.depart || a.arrive - b.arrive);
}


// 역별로 가장 가까운 직통편과 열차가 많은 역을 먼저 남긴다.
function recommended(list) {
  const ranked = [...list].sort((a,b) => Number(b.direct)-Number(a.direct) || a.km-b.km);
  if (!ranked.length) return [];
  const busiest = ranked.reduce((best,s) => s.count > best.count ? s : best);
  return [...new Set([ranked[0],busiest,...ranked])].slice(0,3).map(s=>s.name);
}

function plan(trains,q,now=koreaNow()) {
  const options = {};
  for (const field of ['from','to']) {
    const other = field === 'from' ? 'to' : 'from';
    const radius = q.expand ? (q.radius?.[field] ?? 70) : 0;
    options[field] = nearby(q[field],q[other],radius);
  }
  // 계획 시각 오차는 조회 구간 선정에만 허용한다. 알림은 실제 시각으로 판정한다.
  const candidates = scheduled(trains,q,now,10,[...options.from.keys()],[...options.to.keys()]);
  const lists = {}, picks = {};
  for (const field of ['from','to']) {
    const other = field === 'from' ? 'to' : 'from';
    const byName = new Map();
    for (const row of candidates) {
      const name = row[field];
      if (name === q[field]) continue;
      if (!byName.has(name)) byName.set(name,{name,km:options[field].get(name),numbers:new Set(),direct:false});
      const station = byName.get(name);
      station.numbers.add(row.no);
      if (row[other] === q[other]) station.direct = true;
    }
    lists[field] = [...byName.values()].map(({name,km,numbers,direct}) =>
      ({name,km,count:numbers.size,direct})).sort((a,b)=>a.km-b.km);
    picks[field] = q.pick?.[field]?.filter(s=>byName.has(s)) ?? recommended(lists[field]);
  }
  // 양쪽 모두 일반역인 경우에도 같은 열차로 이어지는 조합을 보장한다.
  const selected = r => (r.from === q.from || picks.from.includes(r.from)) &&
    (r.to === q.to || picks.to.includes(r.to));
  if (!q.pick && candidates.length && !candidates.some(selected)) {
    const total = r => options.from.get(r.from) + options.to.get(r.to);
    const best = candidates.reduce((a,b)=>total(a)<=total(b)?a:b);
    for (const field of ['from','to']) {
      if (best[field] !== q[field] && !picks[field].includes(best[field])) picks[field][0] = best[field];
    }
  }
  const routes = candidates.filter(selected);
  const rows = routes.filter(r => timeFits(r.depart,q.earliest,q.latest) &&
    timeFits(r.arrive%1440,q.arriveFrom,q.arriveBy));
  const origins = [q.from,...picks.from], destinations = [q.to,...picks.to];
  const jobs = jobsFor(routes,q,origins,destinations);
  return {lists,picks,rows,jobs};
}

function jobsFor(rows,q,origins,destinations) {
  const pairs = new Map();
  for (const row of rows) {
    const key = row.from + '/' + row.to;
    if (!pairs.has(key)) {
      pairs.set(key, {from:row.from, to:row.to, date:row.date,
        hour:Math.floor((q.earliest > q.latest ? 0 : q.earliest)/60),
        end:clock(q.earliest > q.latest ? 1439 : q.latest)});
    }
  }
  return [...pairs.values()].sort((a,b) =>
    Number(b.to === q.to) - Number(a.to === q.to) ||
    origins.indexOf(a.from) - origins.indexOf(b.from) ||
    destinations.indexOf(a.to) - destinations.indexOf(b.to));
}

function checkedRow(job, result, q, now = koreaNow()) {
  if (!Number.isInteger(result?.no) || result.no <= 0 || result.no > 99999) return;
  if (!['일반실','특실','우등실','매진'].includes(result.seats)) return;
  const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (typeof result.depart !== 'string' || typeof result.arrive !== 'string' ||
      !validTime.test(result.depart) || !validTime.test(result.arrive)) return;
  const depart = minutes(result.depart);
  const arrival = minutes(result.arrive);
  if (!timeFits(depart,q.earliest,q.latest) || !timeFits(arrival,q.arriveFrom,q.arriveBy)) return;
  if (job.date + 'T' + result.depart <= now) return;
  const arrive = arrival >= depart ? arrival : arrival + 1440;
  return {key:[job.date,result.no,job.from,job.to].join('/'),date:job.date,
    from:job.from,to:job.to,no:result.no,kind:'KTX',depart,arrive,
    changes:Number(job.from !== q.from) + Number(job.to !== q.to)};
}

// 2+2 일반실의 빈자리 목록만 받는다. 매진 등 다른 문구가 섞이면 위치를 추측하지 않는다.
function seatChoices(text,preference) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const choices = new Map();
  let car, needsSeat = false;
  const tokens = text.toUpperCase().replace(/호차/g,'호차 ').trim().split(/[\s,·/]+/);
  for (const token of tokens) {
    if (/^(?:0?[1-9]|1\d|20)호차$/.test(token)) {
      if (needsSeat) return [];
      car = parseInt(token,10);
      needsSeat = true;
      continue;
    }
    if (!car || !/^(?:0?[1-9]|[1-9]\d)[ABCD]$/.test(token)) return [];
    needsSeat = false;
    const number = token.replace(/^0/,'');
    const side = /[AD]$/.test(number) ? 'window' : 'aisle';
    const label = car+'호차 '+number+' '+(side === 'window' ? '창가석' : '복도석');
    choices.set(label,{label,side});
  }
  if (needsSeat) return [];
  return [...choices.values()].sort((a,b) => Number(b.side === preference) - Number(a.side === preference));
}

function bestOpening(seats,announced,preference) {
  let first;
  for (const match of seats.values()) {
    if (match.grade === '매진') continue;
    const prior = announced.get(match.row.key);
    // 다시 켠 뒤 같은 열차라도 처음으로 선호 위치가 확인되면 알린다.
    if (match.choice?.side === preference && prior !== preference) return match;
    if (!prior) first ??= match;
  }
  return first;
}

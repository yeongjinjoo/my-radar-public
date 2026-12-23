// 네이버 지도의 기차 조회 화면에 표시된 항목만 읽는다.
if (location.origin !== 'https://pt.map.naver.com' || !location.pathname.startsWith('/end-train/') || window.jaribom) return;
window.jaribom = true;
const post = message => window.chrome.webview.postMessage(message);
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
const all = selector => [...document.querySelectorAll(selector)].filter(el => el.getClientRects().length);
const plain = el => el?.innerText?.replace(/\s/g,'') || '';
const find = (selector,name) => all(selector).find(el => plain(el) === name && !el.disabled);
const button = name => find('button,[role=button]',name);
const stationName = value => value.replace(/역$/,'').replace(/여수EXPO/i,'여수엑스포')
  .replace('김천(구미)','김천구미').replace(/^신경주$/,'경주')
  .replace('진부(오대산)','진부').replace('판교(경기)','판교').replace(/\(통도사\)|\(신경주\)|\(온양온천\)/g,'');
const dateShort = job.date.slice(2).replace(/-/g,'.');

async function wait(read,message,timeout = 6000) {
  const deadline = Date.now() + timeout;
  do {
    const content = document.body.innerText;
    if (/차단되었습니다|접속이 제한|자동화된 요청|비정상적인 접근|보안문자|대기인원|잠시 후 다시 시도/.test(content))
      throw Error('서비스에서 조회를 제한했습니다. 자동 확인을 중지했습니다.');
    const result = read();
    if (result) return result;
    await sleep(160);
  } while (Date.now() < deadline);
  throw Error(message);
}

function field(label) {
  return all('dt').find(dt => plain(dt) === label)?.closest('[role=button],button');
}

async function chooseStation(label,station) {
  const name = stationName(station);
  if (stationName(plain(field(label)?.querySelector('dd'))) === name) return;
  field(label).click();
  const abc = await wait(() => find('[role=tab]','가나다순'),'역 목록을 여는 데 실패했습니다.');
  abc.click();
  const initials = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
  const initial = initials[Math.floor((name.charCodeAt(0) - 44032) / 588)];
  const tab = await wait(() => find('[role=tab]',initial),'역 초성을 찾을 수 없습니다.');
  tab.click();
  const item = await wait(() => all('[role=tabpanel] [role=button], [role=tabpanel] button').find(el =>
    stationName(plain(el).replace(/^지역/,'').replace(/KTX$/,'')) === name
  ),station + '역을 목록에서 찾지 못했습니다.');
  item.click();
  await wait(() => stationName(plain(field(label)?.querySelector('dd'))) === name,station + '역 선택을 확인할 수 없습니다.');
}

async function chooseDay() {
  field('가는날').click();
  const [year,month,day] = job.date.split('-');
  const showing = () => find('strong',year + '.' + month);
  await wait(() => all('strong').some(el => /^\d{4}\.\d{2}$/.test(plain(el))),'달력을 열지 못했습니다.');
  if (!showing()) {
    button('다음달')?.click();
    await wait(showing,'예매 가능 기간을 확인해 주세요.');
  }
  const today = new Date(Date.now()+9*3600000).toISOString().slice(0,10);
  const target = job.date === today ? '오늘' : Number(day) + '일';
  const choice = all('[role=option]').find(el => plain(el.querySelector('strong')) === target && !el.disabled);
  if (!choice) throw Error('선택한 날짜는 조회할 수 없습니다.');
  choice.click();
  await wait(() => all('em').some(el => plain(el).startsWith(job.date.replace(/-/g,'.'))),'탑승일을 확인할 수 없습니다.');
  await sleep(250);
  const time = document.getElementById('time_' + job.hour);
  if (!time || time.disabled) throw Error('희망 출발 시간을 선택할 수 없습니다.');
  time.scrollIntoView({block:'nearest',inline:'center'});
  time.click();
  await wait(() => document.getElementById('time_' + job.hour)?.getAttribute('aria-selected') === 'true','시간 선택을 확인할 수 없습니다.');
  button('적용').click();
  await wait(() => plain(field('가는날')).includes(dateShort) && plain(field('가는날')).includes(')' + job.hour + '시'), '출발일과 시각이 일치하지 않습니다.');
}

function readRows() {
  const results = [];
  for (const times of all('div[id^="train_"]')) {
    const row = times.closest('li');
    const match = times.id.match(/^train_(\d+)_(\d\d:\d\d)_(\d\d:\d\d)$/);
    const title = plain(row?.querySelector('button'));
    if (!match || !title.includes('KTX') || !title.includes('직통')) continue;
    const grades = [...row.querySelectorAll('ul li')].filter(el => el.getClientRects().length);
    const classes = grades.map(el => plain(el).replace(/^(일반|특|우등)실/,'$1'));
    const book = [...row.querySelectorAll('button')].find(el => plain(el) === '예매');
    // 예매 단계로 넘어가지 않고 같은 열차의 일반실에 명시된 빈자리만 전달한다.
    const details = grades.map(el => el.innerText.trim().match(
      /^일반(?:실)?\s*예매\s*가능\s*(\d{1,2}호차[\dABCD호차\s,·/]+)$/i
    )?.[1]).filter(Boolean);
    let seats;
    if (details.length || classes.includes('일반예매가능')) seats = '일반실';
    else if (classes.includes('특예매가능')) seats = '특실';
    else if (classes.includes('우등예매가능')) seats = '우등실';
    if (seats && (!book || book.disabled || book.getAttribute('aria-disabled') === 'true')) seats = undefined;
    if (!seats && classes.length && classes.every(c => /^(일반|특|우등)(매진|입석|예약대기|자유석|입석\+좌석)$/.test(c))) seats = '매진';
    if (!seats) continue;
    const result = {no:Number(match[1]),depart:match[2],arrive:match[3],seats};
    if (seats === '일반실') {
      for (const el of row.querySelectorAll('button[aria-label], [role=button][aria-label]')) {
        if (!el.getClientRects().length || el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
        const seat = el.getAttribute('aria-label').match(/^일반실\s*(\d{1,2}호차\s*\d{1,2}[ABCD])\s*(?:선택|예매)\s*가능$/i);
        if (seat) details.push(seat[1]);
      }
      if (details.length) result.availableSeats = details.join(' ');
    }
    results.push(result);
  }
  return results;
}

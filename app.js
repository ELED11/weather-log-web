import { fetchWeather } from './weather.js';
import { allChecks, addCheck, addMany } from './store.js';

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const clock = t => new Date(t).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
const longDay = k => fromKey(k).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const temp = c => c === null || c === undefined ? null : `${c}°C`;
// O. Reg. 239/02 s. 3.1: three a day October 1 to April 30, one a day May 1 to September 30.
const required = k => { const m = Number(k.slice(5, 7)); return m >= 5 && m <= 9 ? 1 : 3; };

let checks = [], busy = false;
let times = [];
let area = null, areas = [];
try {
  times = JSON.parse(localStorage.getItem('times')) ?? [];
  area = JSON.parse(localStorage.getItem('area'));
} catch { /* storage off */ }

const rows = pairs => `<dl>${pairs.filter(Boolean).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
const checkRow = c => `<li><a href="#check-${esc(c.id)}"><span><b>${esc(clock(c.time))}</b><small>${esc(c.snapshot.locationName)}</small></span>
  <span class="end"><b>${esc(temp(c.snapshot.currentTempC) ?? '–')}</b><small>${esc(c.snapshot.currentCondition ?? '')}</small></span></a></li>`;

function home() {
  const now = new Date(), key = dayKey(now), done = checks.filter(c => c.day === key), need = required(key);
  $('date').textContent = now.toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' });
  $('count').textContent = `${done.length} of ${need}`;
  $('countLabel').textContent = done.length >= need ? 'checks done. Today is covered.' : `check${need > 1 ? 's' : ''} done today`;
  document.body.classList.toggle('covered', done.length >= need);
  $('pips').innerHTML = Array.from({ length: Math.max(need, done.length) }, (_, i) => `<i class="${i < done.length ? 'on' : ''}"></i>`).join('');
  $('area').innerHTML = area ? `Monitoring <b>${esc(area.name)}</b> <a href="#area">Change</a>` : '';
  if (!busy) $('go').textContent = area ? 'Check weather now' : 'Choose your area';
  const hm = `${pad(now.getHours())}:${pad(now.getMinutes())}`, next = times.find(t => t > hm);
  $('next').textContent = !times.length ? '' : next ? `Next planned check: ${label(next)}` : 'No more planned checks today';
  $('today').innerHTML = done.map(checkRow).join('') || '<li class="none">No checks yet today</li>';
}
const label = t => { const [h, m] = t.split(':'); return clock(new Date(2000, 0, 1, h, m)); };

function history() {
  if (!checks.length) return '<h1>History</h1><p>No checks saved yet.</p>';
  const by = Map.groupBy ? Map.groupBy(checks, c => c.day) : checks.reduce((m, c) => m.set(c.day, [...m.get(c.day) ?? [], c]), new Map());
  const days = [], first = [...by.keys()].sort()[0], todayKey = dayKey(new Date());
  for (let d = new Date(); dayKey(d) >= first; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1)) days.push(dayKey(d));
  for (const k of by.keys()) if (k > todayKey) days.unshift(k);
  return `<h1>History</h1>${days.map(k => {
    const list = by.get(k) ?? [], need = required(k), ok = list.length >= need;
    return `<section><h2><span>${esc(longDay(k))}</span><em class="${ok ? 'ok' : k === todayKey ? '' : 'short'}">${list.length} of ${need}</em></h2>
      <ul>${list.map(checkRow).join('') || '<li class="none">No checks</li>'}</ul></section>`;
  }).join('')}`;
}

function detail(c) {
  if (!c) return '<h1>Check not found</h1>';
  const s = c.snapshot, old = s.observedAt && Date.parse(c.time) - Date.parse(s.observedAt) > 3 * 3600e3;
  const when = t => t ? new Date(t).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' }) : 'Not reported';
  const day = (title, key) => `<section><h2>${title}</h2>${s.periods.filter(p => p.day === key).map(p => `<h3>${esc(p.name)}</h3>${rows([
    p.highC !== null && ['High', temp(p.highC)], p.lowC !== null && ['Low', temp(p.lowC)],
    ['Precipitation', p.precipTypes.join(', ') || 'None forecast'],
    ['Amount', p.precipAmount ?? 'No amount forecast'],
    ['Max gust', p.maxGustKmh ? `${p.maxGustKmh} km/h` : 'No gusts forecast']])}<p>${esc(p.summary)}</p>`).join('') || '<p>No forecast periods</p>'}</section>`;
  return `<h1>${esc(clock(c.time))}</h1><p>${esc(longDay(c.day))}</p>
    ${s.warnings.length ? `<p class="warn"><b>In effect:</b> ${esc(s.warnings.join(', '))}</p>` : ''}
    <section><h2>Right now</h2>${rows([['Temperature', temp(s.currentTempC) ?? 'Not reported'], ['Conditions', s.currentCondition ?? 'Not reported'],
      ['Wind', s.currentWindKmh === null ? 'Not reported' : `${s.currentWindKmh} km/h`], ['Wind gust', s.currentGustKmh ? `${s.currentGustKmh} km/h` : 'None reported'],
      ['Station', s.stationName ?? 'Not reported'], ['Observed', when(s.observedAt) + (old ? ' (over 3 hours old)' : '')]])}</section>
    ${day('Today', 'today')}${day('Tomorrow', 'tomorrow')}
    <section><h2>Proof</h2>${rows([['Phone time', when(c.time)], ['Environment Canada time', when(c.serverTime)],
      ['Monitored area', c.area.name], ['Region', c.area.region],
      c.sourceId !== c.area.id && ['Forecast from', `${s.locationName}, ${Math.round(c.distanceKm)} km away, because the forecast for ${c.area.name} was outdated`], ['Forecast issued', when(s.forecastIssuedAt)]])}
    <details><summary>Original Environment Canada record</summary><pre>${esc(JSON.stringify(JSON.parse(c.raw), null, 1))}</pre></details></section>`;
}

function settings() {
  return `<h1>Settings</h1><section><h2>Your area</h2><p>${area ? esc(area.name) : 'Not chosen yet'}. <a href="#area">${area ? 'Change' : 'Choose'}</a></p></section><section><h2>Planned check times</h2><p>The main screen shows which one is next. This app can't send alerts, so set phone alarms if you want reminders.</p>
    <ul>${times.map(t => `<li class="time"><b>${esc(label(t))}</b><button class="plain" data-remove="${esc(t)}">Remove</button></li>`).join('') || '<li class="none">None set</li>'}</ul>
    <form id="addTime"><label for="newTime">Add a time</label><input id="newTime" type="time" required><button>Add</button></form></section>
    <section><h2>Copies of your log</h2><p>Your checks are stored only on this phone. Save a backup somewhere else regularly, such as Files or email.</p>
    <button id="csv">Export spreadsheet</button><button id="backup">Save full backup</button>
    <label class="file">Restore from a backup<input id="restore" type="file" accept=".json,application/json"></label><p id="note" role="status"></p></section>`;
}

function areaPage() {
  return `<h1>Your area</h1><p>Pick the area you're responsible for monitoring. Every check uses it, wherever you are.</p>
    <label for="find">Search Ontario areas</label><input id="find" type="search" autocomplete="off" placeholder="Town or region"><ul id="areas">${areaList('')}</ul>`;
}
function areaList(text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return areas.filter(a => words.every(w => `${a.name} ${a.region}`.toLowerCase().includes(w)))
    .map(a => `<li><button class="pick" data-area="${esc(a.id)}"><b>${esc(a.name)}</b><small>${esc(a.region)}</small></button></li>`).join('')
    || '<li class="none">No match. Try a nearby town, or the county.</li>';
}

function route() {
  const h = location.hash.slice(1), main = !h;
  $('home').hidden = !main; $('page').hidden = main;
  if (main) home();
  else $('view').innerHTML = h === 'history' ? history() : h === 'settings' ? settings() : h === 'area' ? areaPage()
    : h.startsWith('check-') ? detail(checks.find(c => c.id === h.slice(6))) : '<h1>Page not found</h1>';
}

async function checkNow() {
  if (busy) return;
  if (!area) { location.hash = 'area'; return; }
  busy = true; $('go').disabled = true; $('error').textContent = '';
  try {
    $('go').textContent = 'Getting the weather…';
    const w = await fetchWeather(area);
    const now = new Date();
    const check = { id: `${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`, time: now.toISOString(), day: dayKey(now),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      area: { ...area }, ...w };
    try { await addCheck(check); } catch { throw new Error("The phone couldn't save this check. Free up some storage and try again."); }
    checks = await allChecks();
    navigator.storage?.persist?.().catch(() => {});
    location.hash = `check-${check.id}`;
  } catch (e) { $('error').textContent = e.message; }
  busy = false; $('go').disabled = false;
  route();
}

async function give(name, type, text) {
  const file = new File([text], name, { type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function csv() {
  const cell = v => { let s = String(v ?? ''); if (/^[=+@\t]/.test(s) || (/^-/.test(s) && isNaN(s))) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
  const join = (c, day, get) => c.snapshot.periods.filter(p => p.day === day).map(p => `${p.name}: ${get(p)}`).join(' | ');
  const temps = p => [p.highC !== null && `high ${p.highC}`, p.lowC !== null && `low ${p.lowC}`].filter(Boolean).join(', ');
  const cols = [['Date', c => c.day], ['Time', c => clock(c.time)], ['Time zone', c => c.timeZone], ['Monitored area', c => c.area.name],
    ['Forecast from', c => c.snapshot.locationName], ['Forecast issued', c => c.snapshot.forecastIssuedAt], ['Current temp C', c => c.snapshot.currentTempC],
    ['Conditions', c => c.snapshot.currentCondition], ['Current gust km/h', c => c.snapshot.currentGustKmh], ['Warnings', c => c.snapshot.warnings.join('; ')],
    ...['today', 'tomorrow'].flatMap(d => [[`${d} temps C`, c => join(c, d, temps)], [`${d} precipitation`, c => join(c, d, p => p.precipTypes.join(', ') || 'none forecast')],
      [`${d} amount`, c => join(c, d, p => p.precipAmount ?? 'No amount forecast')], [`${d} max gust km/h`, c => join(c, d, p => p.maxGustKmh ?? 'none forecast')]])];
  return '\ufeff' + [cols.map(c => cell(c[0])), ...[...checks].reverse().map(k => cols.map(c => cell(c[1](k))))].map(r => r.join(',')).join('\r\n');
}

async function restore(file) {
  try {
    const list = JSON.parse(await file.text()).checks, have = new Set(checks.map(c => c.id));
    const good = c => c && [c.id, c.time, c.day, c.raw].every(x => typeof x === 'string') && !isNaN(Date.parse(c.time)) && /^\d{4}-\d\d-\d\d$/.test(c.day)
      && [c.area?.id, c.area?.name, c.area?.region].every(x => typeof x === 'string') && Number.isFinite(c.distanceKm) && Array.isArray(c.snapshot?.periods) && Array.isArray(c.snapshot?.warnings);
    if (!list.every(good)) throw 0;
    const fresh = list.filter(c => !have.has(c.id) && have.add(c.id));
    await addMany(fresh); checks = await allChecks();
    $('note').textContent = `Restored ${fresh.length} check${fresh.length === 1 ? '' : 's'}. ${list.length - fresh.length} already here.`;
  } catch { $('note').textContent = "That file couldn't be restored. Pick a full backup saved from this app."; }
}

function setTimes(t) {
  times = [...new Set(t)].sort();
  try { localStorage.setItem('times', JSON.stringify(times)); } catch { /* storage off */ }
  route();
}

$('go').onclick = checkNow;
$('view').addEventListener('click', e => {
  const t = e.target, pick = t.closest('[data-area]');
  if (pick) {
    area = areas.find(a => a.id === pick.dataset.area);
    try { localStorage.setItem('area', JSON.stringify(area)); } catch { /* storage off */ }
    location.hash = '';
  }
  if (t.dataset.remove) setTimes(times.filter(x => x !== t.dataset.remove));
  if (t.id === 'csv') give(`weather-checks-${dayKey(new Date())}.csv`, 'text/csv', csv());
  if (t.id === 'backup') give(`weather-backup-${dayKey(new Date())}.json`, 'application/json', JSON.stringify({ app: 'road-weather-log', version: 1, checks }));
});
$('view').addEventListener('submit', e => { e.preventDefault(); if ($('newTime').value) setTimes([...times, $('newTime').value]); });
$('view').addEventListener('input', e => { if (e.target.id === 'find') $('areas').innerHTML = areaList(e.target.value); });
$('view').addEventListener('change', e => { if (e.target.id === 'restore' && e.target.files[0]) restore(e.target.files[0]); });
addEventListener('hashchange', () => { route(); scrollTo(0, 0); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && !location.hash) home(); });
setInterval(() => { if (!location.hash) home(); }, 30000);

$('install').hidden = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
navigator.serviceWorker?.register('sw.js').catch(() => {});
try { areas = await (await fetch('areas.json')).json(); } catch { /* the list shows as empty */ }
try { checks = await allChecks(); } catch { $('error').textContent = "This browser isn't letting the app save. Turn off private browsing before you check."; }
route();

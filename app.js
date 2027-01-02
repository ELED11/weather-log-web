import { fetchWeather, distanceKm } from './weather.js';
import { fetchSpot, fetchStation, fetchAlerts, findArea } from './spot.js';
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
// Weather that has been shown but not logged. It is dropped once it's too old to stand as a current check.
let draft = null;
const DRAFT_LIFE = 30 * 60e3;
const liveDraft = () => draft && Date.now() - Date.parse(draft.shownAt) < DRAFT_LIFE ? draft : null;
let times = [];
let copied = null, snoozed = null; // when the last full backup was saved, and when to nudge again after "Remind me in a week"
let place = null, areas = [], places = [];
try {
  times = JSON.parse(localStorage.getItem('times')) ?? [];
  place = JSON.parse(localStorage.getItem('place'));
  copied = localStorage.getItem('copied');
  snoozed = localStorage.getItem('snoozed');
} catch { /* storage off */ }

const rows = pairs => `<dl>${pairs.filter(Boolean).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
const checkRow = c => `<li><a href="#check-${esc(c.id)}"><span><b>${esc(clock(c.time))}</b><small>${esc((c.place ?? c.area).name)}</small></span>
  <span class="end"><b>${esc(temp(c.spot?.nowC ?? c.station?.tempC ?? c.snapshot.currentTempC) ?? '–')}</b><small>${esc(c.snapshot.currentCondition ?? '')}</small></span></a></li>`;

function home() {
  const now = new Date(), key = dayKey(now), done = checks.filter(c => c.day === key), need = required(key);
  $('date').textContent = now.toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' });
  $('count').textContent = `${done.length} of ${need}`;
  $('countLabel').textContent = done.length >= need ? 'checks done. Today is covered.' : `check${need > 1 ? 's' : ''} done today`;
  document.body.classList.toggle('covered', done.length >= need);
  $('pips').innerHTML = Array.from({ length: Math.max(need, done.length) }, (_, i) => `<i class="${i < done.length ? 'on' : ''}"></i>`).join('');
  $('area').innerHTML = place ? `Monitoring <b>${esc(place.name)}</b> <a href="#area">Change</a>` : '';
  const waiting = !busy && !!liveDraft();
  $('unfinished').hidden = !waiting;
  document.body.classList.toggle('waiting', waiting);
  if (!busy) $('go').textContent = !place ? 'Choose your township' : waiting ? 'Get the weather again' : 'Check weather now';
  $('nudge').hidden = !copyDue(now);
  if (!$('nudge').hidden) copies();
  $('nudgeText').textContent = `${copied ? `Your last backup was ${shortDate(copied)}.` : "You haven't saved a backup yet."} Your checks are only on this phone. Tap below, choose Mail, and send the backup and spreadsheet to yourself.`;
  const hm = `${pad(now.getHours())}:${pad(now.getMinutes())}`, next = times.find(t => t > hm);
  $('next').textContent = !times.length ? '' : next ? `Next planned check: ${label(next)}` : 'No more planned checks today';
  $('today').innerHTML = done.map(checkRow).join('') || '<li class="none">No checks yet today</li>';
}

/** A copy is due on the last day of the month, counting from the last backup, or from the first check if there has never been one.
 * A backup made on that day covers the month, so the next one is due a month later. */
function copyDue(now) {
  if (!checks.length || (copied && checks[0].time <= copied) || (snoozed && now < new Date(snoozed))) return false;
  const from = new Date(copied ?? checks.at(-1).time), lastDay = add => new Date(from.getFullYear(), from.getMonth() + add + 1, 0);
  return now >= (lastDay(0) > from ? lastDay(0) : lastDay(1));
}
const shortDate = t => new Date(t).toLocaleDateString('en-CA', { dateStyle: 'long' });

function remember(key, value) {
  if (key === 'copied') copied = value; else snoozed = value;
  try { localStorage.setItem(key, value); } catch { /* storage off */ }
}

// Compressed, because the original records would soon make the file too big to email.
async function backupFile() {
  const text = JSON.stringify({ app: 'road-weather-log', version: 1, times, place, checks }), name = `weather-backup-${dayKey(new Date())}.json`;
  if (!globalThis.CompressionStream) return new File([text], name, { type: 'application/json' });
  const packed = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
  return new File([packed], `${name}.gz`, { type: 'application/gzip' });
}
const sheetFile = () => new File([csv()], `weather-checks-${dayKey(new Date())}.csv`, { type: 'text/csv' });

// Built before the button is tapped: phones only open the share sheet straight after a tap.
let prepared = {};
function copies() {
  const key = JSON.stringify([dayKey(new Date()), checks.length, checks[0]?.id, times, place]);
  if (prepared.key !== key) {
    prepared = { key, files: backupFile().then(b => [b, sheetFile()]) };
    prepared.files.catch(() => { prepared = {}; });
  }
  return prepared.files;
}

async function saveCopies(withSheet) {
  const now = new Date(), files = await copies();
  const ok = await give(withSheet ? files : files.slice(0, 1));
  if (ok) remember('copied', now.toISOString());
  return ok;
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

const amount = p => [p.snowMm && `snow about ${p.snowMm < 0.5 ? 'a trace' : `${Math.round(p.snowMm)} cm`} (${p.snowMm} mm melted)`,
  p.rainMm && `rain ${p.rainMm} mm`, p.freezingMm && `freezing rain ${p.freezingMm} mm`, p.otherMm && `ice pellets or mixed ${p.otherMm} mm`].filter(Boolean).join(', ') || 'None forecast';

function spotSection(c, when) {
  if (!c.place) return ''; // checks made before exact-spot forecasts
  const s = c.spot, st = c.station;
  const measured = st ? [['Nearest weather station', `${st.name.toLowerCase().replace(/\b[a-z]/g, x => x.toUpperCase())}, ${st.km} km away`],
    ['Measured temperature', temp(st.tempC)], st.windKmh !== null && ['Measured wind', `${st.windKmh} km/h`], ['Measured at', when(st.time)]]
    : [['Nearest weather station', 'No reading available']];
  const top = '<h1 class="split">Forecast for your township</h1>';
  if (!s) return `${top}<section><h2>Right now</h2><p class="warn">The township forecast wasn't available for this check. The regional forecast below was saved.</p>${rows(measured)}</section>`;
  return `${top}<section><h2>Right now</h2>${rows([['Estimated temperature', temp(s.nowC)], ...measured])}</section>`
    + s.periods.map(p => `<section><h2>${p.day === 'today' ? 'Rest of today' : 'Tomorrow'}</h2>${rows([['High', temp(p.highC)], ['Low', temp(p.lowC)],
      ['Precipitation', amount(p)], ['Max gust', p.maxGustKmh ? `${p.maxGustKmh} km/h` : 'No gusts forecast'], !p.whole && ['Forecast ends', when(p.until)]])}</section>`).join('')
    + `<details><summary>Hour by hour</summary>${rows(s.hourly.map(h => [when(h.time), `${temp(h.tempC)}${h.gustKmh ? `, gusts ${h.gustKmh} km/h` : ''}`]))}</details>`;
}

/** The regional forecast shows only its words when there's a township forecast. Its numbers are saved either way. */
function detail(c, isDraft) {
  if (!c) return '<h1>Check not found</h1>';
  const s = c.snapshot, old = s.observedAt && Date.parse(c.time ?? c.shownAt) - Date.parse(s.observedAt) > 3 * 3600e3;
  const when = t => t ? new Date(t).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' }) : 'Not reported';
  const exact = t => new Date(t).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'medium' });
  const day = (title, key) => `<section><h2>${title}</h2>${s.periods.filter(p => p.day === key).map(p => `<h3>${esc(p.name)}</h3>${c.spot ? '' : rows([
    p.highC !== null && ['High', temp(p.highC)], p.lowC !== null && ['Low', temp(p.lowC)],
    ['Precipitation', p.precipTypes.join(', ') || 'None forecast'],
    ['Amount', p.precipAmount ?? 'No amount forecast'],
    ['Max gust', p.maxGustKmh ? `${p.maxGustKmh} km/h` : 'No gusts forecast']])}<p>${esc(p.summary)}</p>`).join('') || '<p>No forecast periods</p>'}</section>`;
  return `${isDraft ? `<h1>Read, then log</h1><p><b>${esc(c.place.name)}</b><br>This isn't logged until you press the button at the bottom.</p><p id="error2" role="alert"></p>`
    : `<h1>${esc(clock(c.time))}</h1><p>${esc(longDay(c.day))}</p>`}
    ${s.warnings.length ? `<p class="warn"><b>In effect:</b> ${esc(s.warnings.join(', '))}</p>` : ''}
    ${spotSection(c, when)}${c.place ? `<h1 class="split">Environment Canada's regional forecast (${esc(s.locationName)})</h1>` : ''}
    ${c.spot && c.station ? '' : `<section><h2>Reported conditions</h2>${rows([['Temperature', temp(s.currentTempC) ?? 'Not reported'], ['Conditions', s.currentCondition ?? 'Not reported'],
      ['Wind', s.currentWindKmh === null ? 'Not reported' : `${s.currentWindKmh} km/h`], ['Wind gust', s.currentGustKmh ? `${s.currentGustKmh} km/h` : 'None reported'],
      ['Station', s.stationName ?? 'Not reported'], ['Observed', when(s.observedAt) + (old ? ' (over 3 hours old)' : '')]])}</section>`}
    ${day('Today', 'today')}${day('Tomorrow', 'tomorrow')}
    <section><h2>Proof</h2>${rows([c.shownAt && ['Weather shown', exact(c.shownAt)], !isDraft && [c.shownAt ? 'Read and logged' : 'Phone time', c.shownAt ? exact(c.time) : when(c.time)], ['Environment Canada time', when(c.serverTime)],
      ['Monitored', c.place ? c.place.name : c.area.name], c.place && ['Spot', `${c.place.lat.toFixed(4)}, ${c.place.lon.toFixed(4)}`],
      c.spot && ['Township forecast', `${c.spot.model} model, run ${when(c.spot.run)}, grid point ${c.spot.gridKm} km away`],
      ['Regional forecast area', `${c.area.name} (${c.area.region})`],
      c.sourceId !== c.area.id && ['Forecast from', `${s.locationName}, ${Math.round(c.distanceKm)} km away, because the forecast for ${c.area.name} was outdated`], ['Regional forecast issued', when(s.forecastIssuedAt)]])}
    <details><summary>Original Environment Canada record</summary><pre>${esc(JSON.stringify(JSON.parse(c.raw), null, 1))}</pre></details></section>
    ${isDraft ? `<div id="logBox"><button id="log">I've read this. Log my check</button></div>` : ''}`;
}

const lastCopy = () => copied ? `Last full backup: ${esc(shortDate(copied))}` : 'No full backup saved yet';

function settings() {
  return `<h1>Settings</h1><section><h2>Your township</h2><p>${place ? esc(place.name) : 'Not chosen yet'}. <a href="#area">${place ? 'Change' : 'Choose'}</a></p></section><section><h2>Planned check times</h2><p>The main screen shows which one is next. This app can't send alerts, so set phone alarms if you want reminders.</p>
    <ul>${times.map(t => `<li class="time"><b>${esc(label(t))}</b><button class="plain" data-remove="${esc(t)}">Remove</button></li>`).join('') || '<li class="none">None set</li>'}</ul>
    <form id="addTime"><label for="newTime">Add a time</label><input id="newTime" type="time" required><button>Add</button></form></section>
    <section><h2>Copies of your log</h2><p>Your checks are stored only on this phone. At the end of each month the app reminds you to email yourself both files: the full backup, which this app can restore, and the spreadsheet, for reading and sharing.</p>
    <p id="lastCopy">${lastCopy()}</p>
    <button id="both">Email my copies</button><p>Choose Mail on the next screen and send it to yourself.</p>
    <button id="csv">Export spreadsheet</button><button id="backup">Save full backup</button>
    <label class="file">Restore from a backup<input id="restore" type="file"></label><p id="note" role="status"></p></section>${CREDIT}`;
}

const CREDIT = `<p class="credit">Data Source: Environment and Climate Change Canada, under its <a href="https://eccc-msc.github.io/open-data/licence/readme_en/">Data Services End-use Licence</a>. Not endorsed by Environment Canada. Place names: Natural Resources Canada, <a href="https://open.canada.ca/en/open-government-licence-canada">Open Government Licence – Canada</a>.</p>`;

function areaPage() {
  return `<h1>Your township</h1><p>Pick the municipality you're responsible for. Every check gets the forecast for the middle of it, wherever you are.</p>
    <label for="find">Search Ontario municipalities</label><input id="find" type="search" autocomplete="off" placeholder="Township, town or district"><ul id="areas">${areaList('')}</ul>
    <h2>Want a different spot?</h2><p>Stand where you want the forecast for, such as your yard or a trouble spot, and save it once.</p><button id="here">Use the spot I'm at now</button><p id="hereNote" role="alert"></p>`;
}
function areaList(text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return '<li class="none">Type a name to see matches.</li>';
  return places.filter(p => words.every(w => `${p.name} ${p.county}`.toLowerCase().includes(w))).slice(0, 40)
    .map(p => `<li><button class="pick" data-place="${esc(p.id)}"><b>${esc(p.name)}</b><small>${esc(p.county)}</small></button></li>`).join('')
    || '<li class="none">No match. Try a nearby town, or your district.</li>';
}

function route() {
  const h = location.hash.slice(1), main = !h;
  $('home').hidden = !main; $('page').hidden = main;
  if (main) home();
  if (h === 'settings' && checks.length) copies();
  if (!main) $('view').innerHTML = h === 'history' ? history() : h === 'settings' ? settings() : h === 'area' ? areaPage()
    : h === 'review' ? (liveDraft() ? detail(draft, true) : '<h1>Nothing to log</h1><p>This weather is out of date or was already logged. Go back and check again.</p>')
    : h.startsWith('check-') ? detail(checks.find(c => c.id === h.slice(6))) : '<h1>Page not found</h1>';
}

async function checkNow() {
  if (busy) return;
  if (!place) { location.hash = 'area'; return; }
  busy = true; $('go').disabled = true; $('error').textContent = $('saved').textContent = '';
  try {
    $('go').textContent = 'Getting the weather…';
    const area = areas.find(a => a.id === place.area);
    if (!area) throw new Error("The app didn't load fully. Close it, open it again with signal, and retry. Nothing was saved.");
    const started = new Date(), skip = () => null;
    const [w, spot, station, alerts] = await Promise.all([fetchWeather(area),
      fetchSpot(place, started, n => { $('go').textContent = `Getting the weather… ${n}%`; }).catch(skip),
      fetchStation(place, started).catch(skip), fetchAlerts(place, started).catch(skip)]);
    if (alerts) w.snapshot.warnings = alerts;
    draft = { shownAt: new Date().toISOString(), place: { ...place }, area: { ...area }, spot, station, ...w };
    location.hash = 'review';
  } catch (e) { $('error').textContent = e.message; }
  busy = false; $('go').disabled = false;
  route();
}

/** Logs the weather on screen. The check's time is when the button was pressed. */
async function logDraft() {
  if (!liveDraft()) { route(); scrollTo(0, 0); return; }
  $('log').disabled = true;
  const now = new Date(), check = { id: `${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`, time: now.toISOString(), day: dayKey(now),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...draft };
  try { await addCheck(check); } catch {
    $('log').disabled = false;
    $('error').textContent = $('error2').textContent = "The phone couldn't save this check. Free up some storage and try again.";
    scrollTo(0, 0);
    return;
  }
  draft = null;
  checks = await allChecks();
  navigator.storage?.persist?.().catch(() => {});
  $('error').textContent = '';
  $('saved').textContent = `Check logged at ${clock(check.time)}`;
  location.hash = '';
}

/** Resolves to false if the person closed the share sheet without choosing anything. */
async function give(files) {
  if (navigator.canShare?.({ files })) {
    try { await navigator.share({ files }); return true; } catch (e) { if (e.name === 'AbortError') return false; }
  }
  for (const file of files) {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    await new Promise(r => setTimeout(r, 300));
  }
  return true;
}

function csv() {
  const cell = v => { let s = String(v ?? ''); if (/^[=+@\t]/.test(s) || (/^-/.test(s) && isNaN(s))) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
  const join = (c, day, get) => c.snapshot.periods.filter(p => p.day === day).map(p => `${p.name}: ${get(p)}`).join(' | ');
  const temps = p => [p.highC !== null && `high ${p.highC}`, p.lowC !== null && `low ${p.lowC}`].filter(Boolean).join(', ');
  const spot = (c, day, get) => { const p = c.spot?.periods.find(x => x.day === day); return p ? get(p) : ''; };
  const cols = [['Date', c => c.day], ['Time', c => clock(c.time)], ['Weather shown', c => c.shownAt && new Date(c.shownAt).toLocaleTimeString('en-CA')], ['Logged', c => new Date(c.time).toLocaleTimeString('en-CA')], ['Time zone', c => c.timeZone], ['Monitored', c => (c.place ?? c.area).name],
    ['Estimated temp now C', c => c.spot?.nowC], ['Nearest station', c => c.station && `${c.station.name}, ${c.station.km} km`], ['Station temp C', c => c.station?.tempC],
    ...[['today', 'Rest of today'], ['tomorrow', 'Tomorrow']].flatMap(([d, n]) => [[`${n} high C`, c => spot(c, d, p => p.highC)], [`${n} low C`, c => spot(c, d, p => p.lowC)],
      [`${n} precipitation`, c => spot(c, d, amount)], [`${n} max gust km/h`, c => spot(c, d, p => p.maxGustKmh ?? 'none forecast')]]),
    ['Regional forecast area', c => c.snapshot.locationName], ['Forecast issued', c => c.snapshot.forecastIssuedAt], ['Reported temp C', c => c.snapshot.currentTempC],
    ['Conditions', c => c.snapshot.currentCondition], ['Current gust km/h', c => c.snapshot.currentGustKmh], ['Warnings', c => c.snapshot.warnings.join('; ')],
    ...['today', 'tomorrow'].flatMap(d => [[`Regional ${d} temps C`, c => join(c, d, temps)], [`Regional ${d} precipitation`, c => join(c, d, p => p.precipTypes.join(', ') || 'none forecast')],
      [`Regional ${d} amount`, c => join(c, d, p => p.precipAmount ?? 'No amount forecast')], [`Regional ${d} max gust km/h`, c => join(c, d, p => p.maxGustKmh ?? 'none forecast')]])];
  return '\ufeff' + [cols.map(c => cell(c[0])), ...[...checks].reverse().map(k => cols.map(c => cell(c[1](k))))].map(r => r.join(',')).join('\r\n');
}

async function restore(file) {
  try {
    const head = new Uint8Array(await file.slice(0, 2).arrayBuffer()), zipped = head[0] === 0x1f && head[1] === 0x8b;
    const saved = JSON.parse(await (zipped ? new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))) : file).text());
    const list = saved.checks, have = new Set(checks.map(c => c.id));
    const good = c => c && [c.id, c.time, c.day, c.raw].every(x => typeof x === 'string') && !isNaN(Date.parse(c.time)) && /^\d{4}-\d\d-\d\d$/.test(c.day)
      && [c.area?.id, c.area?.name, c.area?.region].every(x => typeof x === 'string') && Number.isFinite(c.distanceKm)
      && (!c.place || (typeof c.place.name === 'string' && Number.isFinite(c.place.lat) && Number.isFinite(c.place.lon)))
      && (!c.spot || (Array.isArray(c.spot.periods) && Array.isArray(c.spot.hourly))) && (!c.station || typeof c.station.name === 'string') && Array.isArray(c.snapshot?.periods) && Array.isArray(c.snapshot?.warnings);
    if (!list.every(good)) throw 0;
    const fresh = list.filter(c => !have.has(c.id) && have.add(c.id));
    await addMany(fresh); checks = await allChecks();
    // Settings come back too, but never replace ones already chosen on this phone.
    const p = saved.place, okPlace = p && [p.id, p.name, p.county, p.area].every(x => typeof x === 'string') && Number.isFinite(p.lat) && Number.isFinite(p.lon);
    if (!place && okPlace) { place = p; try { localStorage.setItem('place', JSON.stringify(p)); } catch { /* storage off */ } }
    const good24 = Array.isArray(saved.times) ? saved.times.filter(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)) : [];
    if (!times.length && good24.length) setTimes(good24); // redraws the page, so it comes before the note
    // Everything here is in that file, so it counts as a copy up to its newest check.
    if (list.length && checks.length === new Set(list.map(c => c.id)).size && !(copied > checks[0].time)) remember('copied', checks[0].time);
    $('note').textContent = `Restored ${fresh.length} check${fresh.length === 1 ? '' : 's'}. ${list.length - fresh.length} already here.`;
  } catch { $('note').textContent = "That file couldn't be restored. Pick a full backup saved from this app."; }
}

function setTimes(t) {
  times = [...new Set(t)].sort();
  try { localStorage.setItem('times', JSON.stringify(times)); } catch { /* storage off */ }
  route();
}

function setPlace(p) {
  place = p;
  try { localStorage.setItem('place', JSON.stringify(place)); } catch { /* storage off */ }
  location.hash = '';
}

function useHere() {
  const note = t => { if ($('hereNote')) $('hereNote').textContent = t; };
  if (!navigator.geolocation) return note("This browser can't share your location.");
  note('Finding you…');
  navigator.geolocation.getCurrentPosition(async ({ coords }) => {
    const lat = Number(coords.latitude.toFixed(4)), lon = Number(coords.longitude.toFixed(4));
    if (lat < 41.6 || lat > 56.9 || lon < -95.2 || lon > -74.3) return note('That spot is outside Ontario.');
    const near = places.reduce((a, b) => distanceKm(lat, lon, b.lat, b.lon) < distanceKm(lat, lon, a.lat, a.lon) ? b : a);
    const area = await findArea({ lat, lon }, areas);
    setPlace({ id: 'here', name: `Spot near ${near.name}`, county: near.county, lat, lon, area: area.id });
  }, e => note(e.code === 1 ? 'Location is turned off for this app. Allow it in your phone settings, or pick a township above.' : "Couldn't get your location. Try again outside, or pick a township above."),
  { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 });
}

$('go').onclick = checkNow;
$('finish').onclick = () => { location.hash = 'review'; };
$('nudgeSave').onclick = async () => { if (await saveCopies(true)) $('saved').textContent = "Done. You'll be reminded again at the end of the month."; home(); };
$('nudgeLater').onclick = () => { remember('snoozed', new Date(Date.now() + 7 * 864e5).toISOString()); home(); };
$('view').addEventListener('click', e => {
  const t = e.target, pick = t.closest('[data-place]');
  if (pick) setPlace(places.find(p => p.id === pick.dataset.place));
  if (t.id === 'here') useHere();
  if (t.id === 'log') logDraft();
  if (t.dataset.remove) setTimes(times.filter(x => x !== t.dataset.remove));
  if (t.id === 'csv') give([sheetFile()]);
  if (t.id === 'backup' || t.id === 'both') saveCopies(t.id === 'both').then(() => { if ($('lastCopy')) $('lastCopy').innerHTML = lastCopy(); });
});
$('view').addEventListener('submit', e => { e.preventDefault(); if ($('newTime').value) setTimes([...times, $('newTime').value]); });
$('view').addEventListener('input', e => { if (e.target.id === 'find') $('areas').innerHTML = areaList(e.target.value); });
$('view').addEventListener('change', e => { if (e.target.id === 'restore' && e.target.files[0]) restore(e.target.files[0]); });
addEventListener('hashchange', () => { route(); scrollTo(0, 0); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && !location.hash) home(); });
setInterval(() => { if (!location.hash) home(); }, 30000);

$('install').hidden = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
navigator.serviceWorker?.register('sw.js').catch(() => {});
try { [areas, places] = await Promise.all(['areas.json', 'places.json'].map(async f => (await fetch(f)).json())); } catch { /* the list shows as empty */ }
try { checks = await allChecks(); } catch { $('error').textContent = "This browser isn't letting the app save. Turn off private browsing before you check."; }
route();

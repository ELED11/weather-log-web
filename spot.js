// Environment Canada data for one exact spot: the high-resolution (2.5 km) forecast model,
// the nearest official weather station, and any alerts in effect there. No screen code here.
import { distanceKm } from './weather.js';

const MAPS = 'https://geo.weather.gc.ca/geomet';
const API = 'https://api.weather.gc.ca/collections';
const HOUR = 3600e3;
const TEMP = 'HRDPS-WEonG_2.5km_AirTemp', GUST = 'HRDPS.CONTINENTAL_WGX';
// Running totals since the model run began, in mm of water.
const TOTALS = { all: 'HRDPS.CONTINENTAL_PR', snow: 'HRDPS.CONTINENTAL_SN', rain: 'HRDPS.CONTINENTAL_RN', freezing: 'HRDPS.CONTINENTAL_FR' };
const stamp = t => new Date(t).toISOString().slice(0, 19) + 'Z';
const round = (n, places = 1) => Number(n.toFixed(places)) + 0; // + 0 turns -0 into 0

/** The value at the grid point nearest the spot, or null where the model leaves it blank (no snow, no gusts). */
async function valueAt(layer, time, { lat, lon }, run) {
  const q = new URLSearchParams({
    service: 'WMS', version: '1.3.0', request: 'GetFeatureInfo', layers: layer, query_layers: layer, crs: 'EPSG:4326',
    bbox: [lat - 0.02, lon - 0.02, lat + 0.02, lon + 0.02].join(), width: 3, height: 3, i: 1, j: 1,
    info_format: 'application/json', feature_count: 50, time: stamp(time),
  });
  if (run) q.set('dim_reference_time', run);
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${MAPS}?${q}`, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`status ${res.status}`);
      let best = null;
      for (const f of (await res.json()).features ?? []) { // errors come back as XML, so this throws on them
        const [x, y] = f.geometry.coordinates, km = distanceKm(lat, lon, y, x), value = Number(f.properties.value);
        if (km < 2.2 && Number.isFinite(value) && (!best || km < best.km)) best = { value, km, lat: y, lon: x, run: f.properties.dim_reference_time };
      }
      return best;
    } catch (e) {
      if (attempt === 2) throw e;
      await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
    }
  }
}

async function pool(jobs, size, onDone) {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < jobs.length) { await jobs[next++](); onDone(); }
  }));
}

/** Splits the hours ahead into the rest of today and tomorrow, stopping where the model run ends. */
export function plan(now, runStart) {
  const midnight = add => new Date(now.getFullYear(), now.getMonth(), now.getDate() + add).getTime();
  const start = Math.floor(now.getTime() / HOUR) * HOUR, limit = runStart + 48 * HOUR;
  const list = (from, to) => { const out = []; for (let t = from; t <= to; t += HOUR) out.push(t); return out; };
  return [
    { day: 'today', from: start, to: Math.min(midnight(1), limit), whole: limit >= midnight(1) },
    { day: 'tomorrow', from: midnight(1), to: Math.min(midnight(2), limit), whole: limit >= midnight(2) },
  ].filter(p => p.to > p.from).map(p => ({ ...p, hours: list(p.from, p.to) }));
}

export function summarize(period, temps, gusts, totals) {
  const t = period.hours.map(h => temps.get(h)), g = period.hours.map(h => gusts.get(h)).filter(x => x > 0);
  const fell = {};
  for (const kind of Object.keys(TOTALS)) fell[kind] = Math.max(0, totals[kind].get(period.to) - totals[kind].get(period.from));
  fell.other = fell.all - fell.snow - fell.rain - fell.freezing;
  const mm = Object.fromEntries(Object.entries(fell).map(([k, v]) => [k, v >= (k === 'other' ? 0.5 : 0.1) ? round(v) : 0]));
  return {
    day: period.day, until: new Date(period.to).toISOString(), whole: period.whole,
    highC: round(Math.max(...t)), lowC: round(Math.min(...t)), maxGustKmh: g.length ? Math.round(Math.max(...g) * 3.6) : null,
    snowMm: mm.snow, rainMm: mm.rain, freezingMm: mm.freezing, otherMm: mm.other,
  };
}

export async function fetchSpot(place, now, onProgress = () => {}) {
  const start = Math.floor(now.getTime() / HOUR) * HOUR;
  const first = await valueAt(TEMP, start, place);
  if (!first) throw new Error('no model value here');
  const run = first.run, periods = plan(now, Date.parse(run));
  const hours = [...new Set(periods.flatMap(p => p.hours))], edges = [...new Set(periods.flatMap(p => [p.from, p.to]))];
  const temps = new Map([[start, first.value]]), gusts = new Map();
  const totals = Object.fromEntries(Object.keys(TOTALS).map(k => [k, new Map()]));
  const jobs = [];
  for (const h of hours) {
    if (h !== start) jobs.push(async () => {
      const v = await valueAt(TEMP, h, place, run);
      if (!v) throw new Error('missing temperature');
      temps.set(h, v.value);
    });
    jobs.push(async () => gusts.set(h, (await valueAt(GUST, h, place, run))?.value ?? 0));
  }
  for (const [kind, layer] of Object.entries(TOTALS)) for (const h of edges) jobs.push(async () => {
    const v = await valueAt(layer, h, place, run);
    if (!v && kind === 'all') throw new Error('missing precipitation');
    totals[kind].set(h, v?.value ?? 0);
  });
  let done = 0;
  await pool(jobs, 6, () => onProgress(Math.round(++done / jobs.length * 100)));
  return {
    model: 'HRDPS 2.5 km', run, gridLat: first.lat, gridLon: first.lon, gridKm: round(first.km),
    nowC: round(first.value), periods: periods.map(p => summarize(p, temps, gusts, totals)),
    hourly: hours.map(h => ({ time: stamp(h), tempC: round(temps.get(h)), gustKmh: Math.round(gusts.get(h) * 3.6) })),
  };
}

const getJson = async url => {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return res.json();
};

/** Latest good reading from the nearest station run by Environment Canada or Nav Canada. */
export async function fetchStation({ lat, lon }, now) {
  for (const span of [0.6, 1.8, 4]) {
    const box = [lon - span * 1.4, lat - span, lon + span * 1.4, lat + span].map(n => n.toFixed(3)).join();
    const data = await getJson(`${API}/swob-realtime/items?f=json&limit=2000&bbox=${box}&datetime=${stamp(now.getTime() - 75 * 60e3)}/..`
      + '&properties=stn_nam-value,air_temp,air_temp-qa,date_tm-value,dataset,avg_wnd_spd_10m_pst10mts');
    let best = null;
    for (const f of data.features ?? []) {
      const p = f.properties, [x, y] = f.geometry?.coordinates ?? [];
      if (!/^(msc|nav_canada)-/.test(p.dataset) || typeof p.air_temp !== 'number' || (p['air_temp-qa'] ?? 100) < 100) continue;
      const km = distanceKm(lat, lon, y, x), time = p['date_tm-value'];
      if (!best || km < best.km - 1 || (Math.abs(km - best.km) <= 1 && time > best.time)) {
        best = { name: p['stn_nam-value'], km, time, tempC: p.air_temp, windKmh: typeof p.avg_wnd_spd_10m_pst10mts === 'number' ? Math.round(p.avg_wnd_spd_10m_pst10mts) : null };
      }
    }
    if (best) return { ...best, km: Math.round(best.km) };
  }
  return null;
}

export async function fetchAlerts({ lat, lon }, now) {
  const at = `${lon},${lat},${lon},${lat}`;
  const data = await getJson(`${API}/weather-alerts/items?f=json&limit=50&skipGeometry=true&bbox=${at}`);
  return [...new Set((data.features ?? []).map(f => f.properties)
    .filter(p => p.status_en !== 'ended' && !(Date.parse(p.expiration_datetime) < now.getTime()))
    .map(p => [p.risk_colour_en, p.alert_name_en].filter(x => x && x !== 'None').join(' ')))];
}

/** The forecast area whose official boundary contains the spot. */
export async function findArea({ lat, lon }, areas) {
  const at = `${lon},${lat},${lon},${lat}`;
  let zones = [];
  try { zones = (await getJson(`${API}/public-standard-forecast-zones/items?f=json&skipGeometry=true&bbox=${at}`)).features.map(f => f.id); } catch { /* fall back to nearest */ }
  const inside = areas.filter(a => zones.includes(a.zone)), from = inside.length ? inside : areas;
  return from.reduce((a, b) => distanceKm(lat, lon, b.lat, b.lon) < distanceKm(lat, lon, a.lat, a.lon) ? b : a);
}

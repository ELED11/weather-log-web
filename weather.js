// Environment Canada city-page weather: fetching and reading. No screen code here.
const ENDPOINT = 'https://api.weather.gc.ca/collections/citypageweather-realtime/items';
const HOUR = 3600e3;
const MAX_FORECAST_AGE = 24 * HOUR; // the feed keeps some abandoned records for weeks

// Most values are {en, fr}; take the English one.
const en = v => (v && typeof v === 'object' && 'en' in v ? v.en : v);
const path = (v, ...keys) => keys.reduce((cur, k) => en(cur)?.[k], v);
const str = v => { const e = en(v); return typeof e === 'string' && e ? e : null; };
const num = v => {
  const e = en(v);
  if (e === null || e === undefined || e === '' || typeof e === 'object') return null;
  const n = Number(e);
  return Number.isFinite(n) ? n : null;
};
const issuedAt = f => Date.parse(str(path(f, 'properties', 'forecastGroup', 'timestamp')) ?? '');

export function distanceKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

/** Nearest location whose forecast is recent, or null. */
export function pickNearest(features, lat, lon, now = Date.now()) {
  let best = null;
  for (const f of features) {
    const c = f.geometry?.coordinates;
    if (!Array.isArray(c) || !(now - issuedAt(f) < MAX_FORECAST_AGE)) continue;
    const km = distanceKm(lat, lon, c[1], c[0]);
    if (!best || km < best.km) best = { feature: f, km };
  }
  return best;
}

export function parse(feature, now = new Date()) {
  const p = feature.properties ?? {}, cc = p.currentConditions ?? {}, fg = p.forecastGroup ?? {};
  const weekday = add => new Date(now.getFullYear(), now.getMonth(), now.getDate() + add)
    .toLocaleDateString('en-CA', { weekday: 'long' }).toLowerCase();
  const [yesterday, today, tomorrow] = [-1, 0, 1].map(weekday);

  const periods = [];
  for (const [i, f] of (fg.forecasts ?? []).entries()) {
    if (i > 5) break; // later entries can repeat a weekday name
    const name = str(path(f, 'period', 'value')) ?? '';
    const lower = name.toLowerCase();
    let day;
    if (lower.startsWith(today)) day = 'today';
    else if (lower.startsWith(tomorrow)) day = 'tomorrow';
    // After midnight, last evening's "night" period is still the one in effect.
    else if (lower === `${yesterday} night` && now.getHours() < 8) day = 'today';
    else continue;

    const temps = path(f, 'temperatures', 'temperature') ?? [];
    const temp = cls => num(temps.find(t => str(t.class) === cls)?.value);
    const precip = path(f, 'precipitation');
    const amountValue = num(path(precip, 'accumulation', 'amount', 'value'));
    const gusts = (path(f, 'winds', 'periods') ?? []).map(w => num(path(w, 'gust', 'value'))).filter(g => g > 0);
    periods.push({
      name: name[0].toUpperCase() + name.slice(1), day,
      highC: temp('high'), lowC: temp('low'),
      precipTypes: [...new Set((path(precip, 'precipPeriods') ?? []).map(x => str(x.value)).filter(Boolean))],
      precipAmount: precip?.accumulation
        ? str(precip.textSummary) ?? (amountValue === null ? null : `${amountValue} ${str(path(precip, 'accumulation', 'amount', 'units')) ?? ''}`.trim())
        : null,
      maxGustKmh: gusts.length ? Math.max(...gusts) : null,
      summary: str(f.textSummary) ?? '',
    });
  }

  return {
    locationName: str(p.name) ?? 'Unknown',
    stationName: str(path(cc, 'station', 'value')),
    observedAt: str(cc.timestamp),
    currentTempC: num(path(cc, 'temperature', 'value')),
    currentCondition: str(cc.condition),
    currentWindKmh: num(path(cc, 'wind', 'speed', 'value')),
    currentGustKmh: num(path(cc, 'wind', 'gust', 'value')) || null,
    forecastIssuedAt: str(fg.timestamp),
    warnings: (Array.isArray(p.warnings) ? p.warnings : [])
      .filter(w => !(Date.parse(str(w.expiryTime) ?? '') < now.getTime()))
      .map(w => str(w.description)).filter(Boolean),
    periods,
  };
}

async function getFeatures(query) {
  try {
    const res = await fetch(`${ENDPOINT}?f=json&lang=en&${query}`, { cache: 'no-store', signal: AbortSignal.timeout(45000) });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data.features)) throw new Error('no features');
    return data;
  } catch {
    throw new Error("Couldn't get the weather from Environment Canada. Check your signal and try again. Nothing was saved.");
  }
}

/** Weather for the monitored area, or the nearest area with an up-to-date forecast if its own is outdated. */
export async function fetchWeather(area) {
  const { lat, lon } = area;
  const box = span => 'limit=500&bbox=' + [lon - span * 1.4, lat - span, lon + span * 1.4, lat + span].map(n => n.toFixed(3)).join();
  for (const query of [`identifier=${encodeURIComponent(area.id)}`, box(0.6), box(1.5), box(3.5)]) {
    const data = await getFeatures(query);
    const hit = pickNearest(data.features, lat, lon);
    if (hit) {
      return {
        snapshot: parse(hit.feature), sourceId: String(hit.feature.id), distanceKm: hit.km,
        serverTime: data.timeStamp ?? null, raw: JSON.stringify(hit.feature),
      };
    }
  }
  throw new Error('No up-to-date Environment Canada forecast was found for your area. Nothing was saved.');
}

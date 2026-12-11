// BenjiWorks Holiday Travel Weather + Holiday Storm Alerts — two paid
// services, live data from the US National Weather Service (api.weather.gov,
// keyless, no daily cap) + Open-Meteo geocoding (keyless).
// US-ONLY: NWS covers the United States only; non-US places return
// verdict "unsupported" and say so. The NWS forecast covers 7 days ahead:
// a requested date beyond the current window returns verdict
// "out_of_range" with the latest forecastable date — never a made-up
// forecast. No outcome is promised. No API keys.
import { setTimeout as sleep } from "node:timers/promises";

export const TRAVEL_PRICE_USD = 0.01;
export const ALERTS_PRICE_USD = 0.01;
export const DEFAULT_DATE = "2026-12-24";
export const DEFAULT_PLACES = [
  { name: "New York", lat: 40.71427, lon: -74.00597 },
  { name: "Chicago", lat: 41.85003, lon: -87.65005 },
  { name: "Denver", lat: 39.73915, lon: -104.9847 },
];
export const MAX_PLACES = 4;

const NWS_BASE = "https://api.weather.gov";
const GEO_BASE = "https://geocoding-api.open-meteo.com/v1/search";
const NWS_UA = "BenjiWorks-Weather/1.0 (contact: korvaelszn@gmail.com)";
const FETCH_TIMEOUT_MS = 10000;
const PLACE_BUDGET_MS = 35000;

// Disruption thresholds (stated in every response): a trip is HIGH risk
// when the day brings 10mm+ of snow, 60+ kph wind gusts, or a 70%+
// precipitation chance while snow/ice is in the forecast text; MEDIUM
// when any snow falls, precip chance is 50%+, or gusts reach 40 kph.
export const DISRUPTION_THRESHOLDS = {
  high_snowfall_mm: 10,
  high_wind_gust_kph: 60,
  high_precip_prob_pct: 70,
  medium_snowfall_mm: 0,
  medium_precip_prob_pct: 50,
  medium_wind_gust_kph: 40,
};

async function fetchJson(url, { timeoutMs = FETCH_TIMEOUT_MS, headers = {} } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal, redirect: "follow" });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* non-JSON body */ }
    return { ok: res.ok, status: res.status, data, text };
  } catch (e) {
    return { ok: false, status: 0, data: null, error: e && e.message ? e.message : String(e) };
  } finally {
    clearTimeout(t);
  }
}

function parseISODuration(s) {
  if (typeof s !== "string") return 0;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(s);
  if (!m) return 0;
  const days = Number(m[1] || 0), hours = Number(m[2] || 0), mins = Number(m[3] || 0), secs = Number(m[4] || 0);
  return (((days * 24 + hours) * 60 + mins) * 60 + secs) * 1000;
}

// Sum grid values (snowfall mm, wind gust kph) whose valid-time interval
// overlaps the requested date (UTC day). Values are per-interval totals
// (snowfall) or instantaneous samples (wind) — for wind we take the max.

function sumSnowfall(values, dateStr) {
  const dayStart = Date.parse(`${dateStr}T00:00:00Z`);
  const dayEnd = Date.parse(`${dateStr}T23:59:59.999Z`);
  let sum = 0, intervals = 0;
  for (const v of values || []) {
    if (!v || typeof v.value !== "number" || typeof v.validTime !== "string") continue;
    const [startStr, durStr] = v.validTime.split("/");
    const start = Date.parse(startStr);
    if (Number.isNaN(start)) continue;
    const end = start + parseISODuration(durStr || "PT1H");
    if (start < dayEnd && end > dayStart) { sum += v.value; intervals += 1; }
  }
  return { sum: Math.round(sum * 10) / 10, intervals };
}

function maxWindGust(values, dateStr) {
  const dayStart = Date.parse(`${dateStr}T00:00:00Z`);
  const dayEnd = Date.parse(`${dateStr}T23:59:59.999Z`);
  let max = null, intervals = 0;
  for (const v of values || []) {
    if (!v || typeof v.value !== "number" || typeof v.validTime !== "string") continue;
    const [startStr, durStr] = v.validTime.split("/");
    const start = Date.parse(startStr);
    if (Number.isNaN(start)) continue;
    const end = start + parseISODuration(durStr || "PT1H");
    if (start < dayEnd && end > dayStart) {
      intervals += 1;
      if (max === null || v.value > max) max = v.value;
    }
  }
  return { max: max === null ? null : Math.round(max * 10) / 10, intervals };
}

function parseWindMph(windSpeed) {
  // NWS period windSpeed: "16 mph" or "13 to 16 mph".
  if (typeof windSpeed !== "string") return null;
  const nums = windSpeed.match(/(\d+(?:\.\d+)?)/g);
  if (!nums) return null;
  return Math.max(...nums.map(Number));
}

function fToC(f) { return Math.round(((f - 32) * 5 / 9) * 10) / 10; }
function mphToKph(mph) { return Math.round(mph * 1.60934 * 10) / 10; }

async function geocode(name) {
  const url = `${GEO_BASE}?name=${encodeURIComponent(name)}&count=5&language=en&format=json`;
  const r = await fetchJson(url);
  if (!r.ok || !r.data || !Array.isArray(r.data.results) || r.data.results.length === 0) return null;
  const us = r.data.results.find((x) => x.country_code === "US");
  const pick = us || r.data.results[0];
  return {
    name: pick.name,
    lat: pick.latitude,
    lon: pick.longitude,
    country: pick.country_code || null,
    admin1: pick.admin1 || null,
    display: [pick.name, pick.admin1, pick.country].filter(Boolean).join(", "),
  };
}

async function resolvePlace(p) {
  if (p && typeof p.lat === "number" && typeof p.lon === "number") {
    return { name: p.name || `${p.lat},${p.lon}`, lat: p.lat, lon: p.lon, source: "coordinates" };
  }
  if (p && typeof p.name === "string" && p.name.trim()) {
    const g = await geocode(p.name.trim());
    if (!g) return { verdict: "unresolved", name: p.name.trim(), reason: `Could not geocode "${p.name.trim()}" — no matching place found.` };
    if (g.country !== "US") {
      return { verdict: "unsupported", name: g.display, lat: g.lat, lon: g.lon, reason: `Geocoded to ${g.display} — outside NWS (US-only) coverage.` };
    }
    return { name: g.display, lat: g.lat, lon: g.lon, source: "geocoded" };
  }
  return { verdict: "unresolved", name: "", reason: "Place needs a name or lat/lon coordinates." };
}

function parsePlacesInput(body, { defaults } = {}) {
  if (!body || typeof body !== "object") body = {};
  let places = body.places;
  let inputSource = "request";
  if (places === undefined) {
    places = defaults;
    inputSource = "defaults (no places supplied with the paid request — ran on the documented default places)";
  }
  if (!Array.isArray(places) || places.length === 0) {
    return { ok: false, error: "places must be a non-empty array of {name} or {name, lat, lon} (1-4 places)" };
  }
  if (places.length > MAX_PLACES) {
    return { ok: false, error: `at most ${MAX_PLACES} places per call` };
  }
  return { ok: true, places, inputSource };
}

function parseDateInput(body) {
  if (!body || typeof body !== "object") body = {};
  let date = body.date;
  let dateSource = "request";
  if (date === undefined) { date = DEFAULT_DATE; dateSource = "default"; }
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    return { ok: false, error: "date must be YYYY-MM-DD" };
  }
  return { ok: true, date, dateSource };
}

async function withBudget(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => { timer = setTimeout(() => resolve({ __timeout: true }), ms); }),
    ]);
  } finally { clearTimeout(timer); }
}

async function travelForPlace(place, date) {
  const resolved = await resolvePlace(place);
  if (resolved.verdict) {
    return { name: resolved.name || (place && place.name) || "", lat: resolved.lat ?? null, lon: resolved.lon ?? null, verdict: resolved.verdict, reason: resolved.reason, disruption_risk: null };
  }
  const { name, lat, lon } = resolved;
  const base = { name, lat, lon, source: "api.weather.gov" };
  const points = await fetchJson(`${NWS_BASE}/points/${lat},${lon}`, { headers: { "User-Agent": NWS_UA, Accept: "application/geo+json" } });
  if (!points.ok || !points.data || !points.data.properties) {
    if (points.status === 404) {
      return { ...base, verdict: "unsupported", reason: "NWS has no forecast point for these coordinates — outside US coverage.", disruption_risk: null };
    }
    return { ...base, verdict: "unreachable", reason: `NWS points lookup failed (HTTP ${points.status || "network error"}).`, disruption_risk: null };
  }
  const props = points.data.properties;
  const [fc, grid] = await Promise.all([
    fetchJson(props.forecast, { headers: { "User-Agent": NWS_UA, Accept: "application/geo+json" } }),
    fetchJson(props.forecastGridData, { headers: { "User-Agent": NWS_UA, Accept: "application/geo+json" } }),
  ]);
  if (!fc.ok || !fc.data || !Array.isArray(fc.data.properties?.periods)) {
    return { ...base, verdict: "unreachable", reason: `NWS forecast fetch failed (HTTP ${fc.status || "network error"}).`, disruption_risk: null };
  }
  const periods = fc.data.properties.periods;
  const dayPeriods = periods.filter((p) => typeof p.startTime === "string" && p.startTime.slice(0, 10) === date);
  const period = dayPeriods.find((p) => p.isDaytime) || dayPeriods[0];
  if (!period) {
    const lastDate = periods.length ? periods[periods.length - 1].startTime.slice(0, 10) : null;
    return {
      ...base, verdict: "out_of_range",
      reason: `NWS forecasts 7 days ahead — ${date} is beyond the current window${lastDate ? ` (latest forecastable date: ${lastDate})` : ""}. Ask again closer to the date.`,
      disruption_risk: null,
    };
  }
  const tempC = period.temperatureUnit === "F" ? fToC(period.temperature) : period.temperature;
  const precipProb = period.probabilityOfPrecipitation && typeof period.probabilityOfPrecipitation.value === "number"
    ? period.probabilityOfPrecipitation.value : null;
  const forecastText = `${period.shortForecast || ""} ${period.detailedForecast || ""}`;
  let snowfallMm = null, windKph = null;
  if (grid.ok && grid.data && grid.data.properties) {
    const gp = grid.data.properties;
    if (gp.snowfallAmount) snowfallMm = sumSnowfall(gp.snowfallAmount.values, date).sum;
    if (gp.windGust) {
      const g = maxWindGust(gp.windGust.values, date);
      windKph = g.max;
    }
  }
  if (windKph === null) {
    const mph = parseWindMph(period.windSpeed);
    windKph = mph === null ? null : mphToKph(mph);
  }
  const snowWords = /snow|ice|freez|sleet|blizzard/i.test(forecastText);
  const t = DISRUPTION_THRESHOLDS;
  let risk = "low", reason = "No snow, low precipitation chance, and gusts below the medium threshold.";
  if (
    (snowfallMm !== null && snowfallMm >= t.high_snowfall_mm) ||
    (windKph !== null && windKph >= t.high_wind_gust_kph) ||
    (precipProb !== null && precipProb >= t.high_precip_prob_pct && snowWords)
  ) {
    risk = "high";
    reason = "High disruption risk: " + [
      snowfallMm !== null && snowfallMm >= t.high_snowfall_mm ? `${snowfallMm}mm snow expected` : null,
      windKph !== null && windKph >= t.high_wind_gust_kph ? `wind gusts ${windKph} kph` : null,
      precipProb !== null && precipProb >= t.high_precip_prob_pct && snowWords ? `${precipProb}% precipitation chance with snow/ice in the forecast` : null,
    ].filter(Boolean).join("; ") + ".";
  } else if (
    (snowfallMm !== null && snowfallMm > t.medium_snowfall_mm) ||
    (precipProb !== null && precipProb >= t.medium_precip_prob_pct) ||
    (windKph !== null && windKph >= t.medium_wind_gust_kph)
  ) {
    risk = "medium";
    reason = "Medium disruption risk: " + [
      snowfallMm !== null && snowfallMm > t.medium_snowfall_mm ? `${snowfallMm}mm snow expected` : null,
      precipProb !== null && precipProb >= t.medium_precip_prob_pct ? `${precipProb}% precipitation chance` : null,
      windKph !== null && windKph >= t.medium_wind_gust_kph ? `wind gusts ${windKph} kph` : null,
    ].filter(Boolean).join("; ") + ".";
  }
  return {
    ...base, date, verdict: "ok",
    temp_c: tempC, snowfall_mm: snowfallMm,
    precipitation_probability_pct: precipProb, wind_kph: windKph,
    short_forecast: period.shortForecast || null,
    disruption_risk: risk, reason,
  };
}

export async function checkTravelWeather(body) {
  const parsed = parsePlacesInput(body, { defaults: DEFAULT_PLACES });
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const dateParsed = parseDateInput(body);
  if (!dateParsed.ok) return { ok: false, error: dateParsed.error };
  const { places, inputSource } = parsed;
  const { date } = dateParsed;
  const results = await Promise.all(places.map(async (place) => {
    const r = await withBudget(travelForPlace(place, date), PLACE_BUDGET_MS);
    if (r && r.__timeout) {
      return { name: (place && place.name) || "", lat: (place && place.lat) ?? null, lon: (place && place.lon) ?? null, verdict: "unreachable", reason: "Timed out waiting on NWS for this place.", disruption_risk: null };
    }
    return r;
  }));
  const rank = { high: 3, medium: 2, low: 1 };
  const worst = results
    .filter((r) => r.verdict === "ok" && r.disruption_risk)
    .sort((a, b) => (rank[b.disruption_risk] || 0) - (rank[a.disruption_risk] || 0))[0] || null;
  return {
    ok: true,
    date,
    scope: "us-only (api.weather.gov covers the United States; non-US places return verdict unsupported)",
    forecast_window: "NWS forecasts 7 days ahead — dates beyond the current window return verdict out_of_range with the latest forecastable date",
    disruption_thresholds: DISRUPTION_THRESHOLDS,
    places: results,
    worst_leg: worst ? { name: worst.name, disruption_risk: worst.disruption_risk, reason: worst.reason } : null,
    counts: { places: results.length, ok: results.filter((r) => r.verdict === "ok").length, out_of_range: results.filter((r) => r.verdict === "out_of_range").length, unsupported: results.filter((r) => r.verdict === "unsupported").length },
    input_source: inputSource,
    fetched_at: new Date().toISOString(),
  };
}

async function alertsForPlace(place) {
  const resolved = await resolvePlace(place);
  if (resolved.verdict) {
    return { name: resolved.name || (place && place.name) || "", lat: resolved.lat ?? null, lon: resolved.lon ?? null, verdict: resolved.verdict, reason: resolved.reason, alerts: [], any_severe: false };
  }
  const { name, lat, lon } = resolved;
  const base = { name, lat, lon, source: "api.weather.gov" };
  const r = await fetchJson(`${NWS_BASE}/alerts?point=${lat},${lon}`, { headers: { "User-Agent": NWS_UA, Accept: "application/geo+json" } });
  if (!r.ok || !r.data || !Array.isArray(r.data.features)) {
    if (r.status === 404) {
      return { ...base, verdict: "unsupported", reason: "NWS has no alert coverage for these coordinates — outside US coverage.", alerts: [], any_severe: false };
    }
    return { ...base, verdict: "unreachable", reason: `NWS alerts lookup failed (HTTP ${r.status || "network error"}).`, alerts: [], any_severe: false };
  }
  const alerts = r.data.features.map((f) => {
    const p = f.properties || {};
    return {
      event: p.event || null,
      severity: p.severity || null,
      headline: p.headline || null,
      effective: p.effective || null,
      expires: p.expires || null,
      area: p.areaDesc || null,
      description: typeof p.description === "string" ? p.description.slice(0, 600) : null,
    };
  });
  const anySevere = alerts.some((a) => a.severity === "Extreme" || a.severity === "Severe");
  return { ...base, verdict: "ok", alerts, any_severe: anySevere, counts: { active: alerts.length, severe: alerts.filter((a) => a.severity === "Extreme" || a.severity === "Severe").length } };
}

export async function checkStormAlerts(body) {
  const parsed = parsePlacesInput(body, { defaults: DEFAULT_PLACES });
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const { places, inputSource } = parsed;
  const results = await Promise.all(places.map(async (place) => {
    const r = await withBudget(alertsForPlace(place), PLACE_BUDGET_MS);
    if (r && r.__timeout) {
      return { name: (place && place.name) || "", lat: (place && place.lat) ?? null, lon: (place && place.lon) ?? null, verdict: "unreachable", reason: "Timed out waiting on NWS for this place.", alerts: [], any_severe: false };
    }
    return r;
  }));
  return {
    ok: true,
    scope: "us-only (api.weather.gov covers the United States; non-US places return verdict unsupported)",
    places: results,
    summary: {
      places_checked: results.length,
      places_with_alerts: results.filter((r) => r.verdict === "ok" && r.alerts.length > 0).length,
      total_active_alerts: results.reduce((n, r) => n + (r.alerts ? r.alerts.length : 0), 0),
      severe_alerts: results.reduce((n, r) => n + (r.counts ? r.counts.severe : 0), 0),
    },
    input_source: inputSource,
    fetched_at: new Date().toISOString(),
  };
}

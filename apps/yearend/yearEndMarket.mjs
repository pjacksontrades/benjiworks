// Year-End Market Check — live quotes + daily history from Yahoo Finance's
// keyless chart API (query1.finance.yahoo.com/v8/finance/chart/<SYMBOL>).
// Proof gate passed 2026-12-06 from this environment: SPY/QQQ/DIA/IWM all
// HTTP 200 with real quotes and 5y daily history; an unknown symbol returns
// HTTP 404 with chart.error (clean per-ticker failure path). Stooq failed
// the same gate earlier the same day (empty replies / 404s) and was NOT used.
// No API key. Prices are as of the latest daily bar — markets are closed on
// weekends and holidays, so a Sunday call reports Friday's close.
// Returns are computed on ADJUSTED closes (split/dividend adjusted), so
// change_pct_* are total-return-style moves, not raw price moves.
// Santa rally definition (documented, reproducible): the 7-TRADING-DAY
// window ending at the latest close; prior_5yr_avg is the mean of the same
// 7-trading-day window ending on the closest trading day to the same
// month-day in each of the prior 5 years. years_sampled counts only years
// with a computable window. Nothing is invented: a ticker Yahoo cannot
// resolve is reported {symbol, error: "unavailable"} and metrics that lack
// enough bars are null.

export const YEAREND_PRICE_USD = 0.005;
export const DEFAULT_TICKERS = ["SPY", "QQQ", "DIA", "IWM"];
export const MAX_TICKERS = 10;

const YAHOO_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const FETCH_TIMEOUT_MS = 10000;
const SYMBOL_RE = /^[A-Za-z0-9.^_-]{1,12}$/;

function round2(x) {
  return Math.round(x * 100) / 100;
}

function pct(a, b) {
  if (b === 0 || b === null || b === undefined) return null;
  return round2(((a / b) - 1) * 100);
}

function isoDate(tsSeconds) {
  return new Date(tsSeconds * 1000).toISOString().slice(0, 10);
}

async function fetchYahooChart(symbol, range) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": YAHOO_UA, Accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, error: `yahoo_http_${res.status}` };
    const data = await res.json();
    const chart = data && data.chart;
    if (!chart || chart.error || !chart.result || !chart.result[0]) {
      return { ok: false, error: "unavailable" };
    }
    return { ok: true, result: chart.result[0] };
  } catch (e) {
    return { ok: false, error: e && e.name === "AbortError" ? "timeout" : "fetch_failed" };
  } finally {
    clearTimeout(timer);
  }
}

function buildSeries(result) {
  const ts = result.timestamp || [];
  const quote = (result.indicators && result.indicators.quote && result.indicators.quote[0]) || {};
  const closes = quote.close || [];
  const adj = (result.indicators && result.indicators.adjclose && result.indicators.adjclose[0] && result.indicators.adjclose[0].adjclose) || null;
  const series = [];
  for (let i = 0; i < ts.length; i++) {
    const c = adj && adj[i] != null ? adj[i] : closes[i];
    if (c == null || !Number.isFinite(c)) continue;
    series.push({ t: ts[i], close: c });
  }
  return series;
}

function computeSanta(series, includeHistory) {
  if (!includeHistory) return null;
  const n = series.length;
  if (n < 8) return null;
  const current = pct(series[n - 1].close, series[n - 8].close);
  if (current === null) return null;
  const latest = new Date(series[n - 1].t * 1000);
  const latestYear = latest.getUTCFullYear();
  const month = latest.getUTCMonth();
  const day = latest.getUTCDate();
  const prior = [];
  for (let y = latestYear - 5; y <= latestYear - 1; y++) {
    const target = Date.UTC(y, month, day) / 1000;
    let idx = -1;
    for (let i = 0; i < n; i++) {
      if (series[i].t <= target) idx = i;
      else break;
    }
    if (idx >= 7) {
      const r = pct(series[idx].close, series[idx - 7].close);
      if (r !== null) prior.push(r);
    }
  }
  if (prior.length === 0) {
    return {
      current_7d_window_return_pct: current,
      prior_5yr_avg_7d_window_return_pct: null,
      years_sampled: 0,
      window_definition: "7-trading-day window ending at the latest close; prior-year windows end on the closest trading day to the same month-day",
    };
  }
  const avg = round2(prior.reduce((a, b) => a + b, 0) / prior.length);
  return {
    current_7d_window_return_pct: current,
    prior_5yr_avg_7d_window_return_pct: avg,
    years_sampled: prior.length,
    window_definition: "7-trading-day window ending at the latest close; prior-year windows end on the closest trading day to the same month-day",
  };
}

async function checkOneTicker(symbol, includeHistory) {
  const range = includeHistory ? "5y" : "1y";
  const fetched = await fetchYahooChart(symbol, range);
  if (!fetched.ok) {
    return { symbol, error: "unavailable", source_detail: fetched.error };
  }
  const result = fetched.result;
  const meta = result.meta || {};
  const series = buildSeries(result);
  if (series.length === 0) {
    return { symbol, error: "unavailable", source_detail: "no_daily_bars" };
  }
  const n = series.length;
  const last = series[n - 1];
  const out = {
    symbol,
    name: meta.longName || meta.shortName || null,
    exchange: meta.exchangeName || meta.fullExchangeName || null,
    currency: meta.currency || "USD",
    last: round2(last.close),
    as_of: isoDate(last.t),
    bars: n,
  };
  out.change_pct_day = n >= 2 ? pct(last.close, series[n - 2].close) : null;
  out.change_pct_5d = n >= 6 ? pct(last.close, series[n - 6].close) : null;
  // 1m: the last bar at or before 30 calendar days before the latest bar.
  const m1Target = last.t - 30 * 86400;
  let m1 = null;
  for (let i = 0; i < n; i++) {
    if (series[i].t <= m1Target) m1 = series[i];
    else break;
  }
  out.change_pct_1m = m1 ? pct(last.close, m1.close) : null;
  // YTD: the last bar before Jan 1 of the latest bar's year.
  const ytdTarget = Date.UTC(new Date(last.t * 1000).getUTCFullYear(), 0, 1) / 1000;
  let ytdBase = null;
  for (let i = 0; i < n; i++) {
    if (series[i].t < ytdTarget) ytdBase = series[i];
    else break;
  }
  out.change_pct_ytd = ytdBase ? pct(last.close, ytdBase.close) : null;
  out.santa_rally = computeSanta(series, includeHistory);
  return out;
}

export function parseYearEndInput(body) {
  if (body === undefined || body === null) body = {};
  if (typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  let tickers = body.tickers;
  let inputSource = "request";
  if (tickers === undefined) {
    tickers = [...DEFAULT_TICKERS];
    inputSource = "defaults (no tickers supplied with the paid request — ran on the documented default tickers)";
  } else {
    if (!Array.isArray(tickers) || tickers.length === 0) {
      return { ok: false, error: "tickers must be a non-empty array of 1-10 symbols" };
    }
    if (tickers.length > MAX_TICKERS) {
      return { ok: false, error: `tickers must be at most ${MAX_TICKERS} symbols` };
    }
    const cleaned = [];
    for (const s of tickers) {
      if (typeof s !== "string" || !SYMBOL_RE.test(s.trim())) {
        return { ok: false, error: `invalid ticker: ${String(s)}` };
      }
      const up = s.trim().toUpperCase();
      if (!cleaned.includes(up)) cleaned.push(up);
    }
    tickers = cleaned;
  }
  let includeHistory = body.include_history;
  if (includeHistory === undefined) {
    includeHistory = true;
  } else if (typeof includeHistory !== "boolean") {
    return { ok: false, error: "include_history must be a boolean" };
  }
  return { ok: true, tickers, includeHistory, inputSource };
}

export async function checkYearEndMarket(body) {
  const parsed = parseYearEndInput(body);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const results = await Promise.all(
    parsed.tickers.map((s) => checkOneTicker(s, parsed.includeHistory)),
  );
  const asOf = results
    .filter((r) => r.as_of)
    .map((r) => r.as_of)
    .sort()
    .pop() || null;
  return {
    ok: true,
    tickers: results,
    as_of: asOf,
    include_history: parsed.includeHistory,
    input_source: parsed.inputSource,
    data_source: "Yahoo Finance chart API (query1.finance.yahoo.com), unofficial keyless endpoint. Prices are as of the latest daily bar; markets are closed on weekends and holidays, so a weekend call reports the last trading day's close. Returns are computed on adjusted closes.",
    generated_at: new Date().toISOString(),
  };
}

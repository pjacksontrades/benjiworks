// Crypto Year-End Check — December-to-date + year-to-date performance
// plus where the December window sits vs prior Decembers, x402 service #20.
// Source: CoinGecko free API (no key), ALREADY proven live in this
// environment (tokenPrice.mjs, service #13). Two calls per token:
//   1. /simple/price (coin ids) or /simple/token_price/base (contracts)
//      for the current price + 24h change.
//   2. /market_chart?days=365 — daily series, first point 2025-12-07,
//      last point = now — for 7d, December-to-date, YTD, Dec high/low,
//      and prior-December returns.
// Hard limits learned live 2026-12-06 (tested from this VM before build):
//   - days=max and days=400/730 return 401 error_code 10012: the free
//     tier is capped at the past 365 days. /coins/{id}/history is 401
//     for the same reason. So prior Decembers can only reach Dec 2025,
//     and only PARTIALLY (series starts Dec 7, 2025 — Dec 1-6 2025 is
//     unknowable on the free tier). The 2025 return is computed Dec 7 ->
//     Dec 31 and labelled partial; nothing earlier is invented.
//   - /simple/price ignores include_7d_change (returns 24h only), so
//     the 7d change is computed from the daily chart series.
//   - /coins/base/contract/{address}/market_chart works for Base tokens.
//   - CoinGecko id "brett" is a DIFFERENT coin than Base BRETT — always
//     price Base tokens by contract, never by id (same trap as #13).
//   - WETH on Base is 0x4200...0006 NOT ...0042. Addresses verified in
//     tokenPrice.mjs 2026-11-29.
// Free tier is ~5-15 calls/min; 1.2s pacing between calls. A 10-token
// batch costs ~20 calls (~24s of pacing + fetch time) inside a 50s
// budget; tokens past the budget are reported missing, never invented.
const CG_DELAY_MS = 1200; // pace CoinGecko calls under the free-tier limit
const TIME_BUDGET_MS = 50000;
const CALL_TIMEOUT_MS = 15000;

export const MAX_TOKENS = 10;
export const DEFAULT_TOKENS = ["BTC", "ETH"];
export const PRICE_USD = 0.005;

// Coin ids for the chain-agnostic majors; Base contracts for the rest.
export const COIN_IDS = { BTC: "bitcoin", ETH: "ethereum" };
export const WELL_KNOWN = {
  USDC: { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
  WETH: { address: "0x4200000000000000000000000000000000000006" },
  AERO: { address: "0x940181a94A35A4569E4529A3CDFB74e38FD98631" },
  DEGEN: { address: "0x4ed4E862860Bed51A9570b96d89aF5E1B0Efefed" },
  BRETT: { address: "0x532f27101965dd16442E59d40670FaF5eBB142E4" },
};
const ADDRESS_TO_SYMBOL = {};
for (const [sym, info] of Object.entries(WELL_KNOWN)) {
  ADDRESS_TO_SYMBOL[info.address.toLowerCase()] = sym;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isAddress = (s) => /^0x[0-9a-fA-F]{40}$/.test(s || "");
const round2 = (n) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
const pct = (now, then) => (typeof now === "number" && typeof then === "number" && then !== 0 ? ((now - then) / then) * 100 : null);

async function fetchJson(url, timeoutMs = CALL_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "benjiworks-crypto-year-end/1.0" },
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON */ }
    return { status: res.status, json, text: text.slice(0, 300) };
  } finally {
    clearTimeout(t);
  }
}

// Current price + 24h change. Coin ids use /simple/price (one call can
// carry several ids, but we call per token to keep pacing uniform);
// Base contracts use /simple/token_price/base (ONE contract per request
// — error_code 10012 for 2+).
async function cgCurrent(req) {
  let url;
  if (req.coinId) {
    url = `https://api.coingecko.com/api/v3/simple/price?ids=${req.coinId}&vs_currencies=usd&include_24hr_change=true`;
  } else {
    url = `https://api.coingecko.com/api/v3/simple/token_price/base?contract_addresses=${req.address.toLowerCase()}&vs_currencies=usd&include_24hr_change=true`;
  }
  const { status, json } = await fetchJson(url);
  if (status === 429) return { error: "coingecko_rate_limited" };
  if (status !== 200 || !json) return { error: `coingecko_http_${status}` };
  const row = req.coinId ? json[req.coinId] : json[req.address.toLowerCase()];
  if (!row || typeof row.usd !== "number") return { error: "not_listed" };
  return {
    price_usd: row.usd,
    change_24h_pct: typeof row.usd_24h_change === "number" ? row.usd_24h_change : null,
  };
}

// Daily price series, 365 days back (free-tier max), last point = now.
async function cgChart(req) {
  let url;
  if (req.coinId) {
    url = `https://api.coingecko.com/api/v3/coins/${req.coinId}/market_chart?vs_currency=usd&days=365`;
  } else {
    url = `https://api.coingecko.com/api/v3/coins/base/contract/${req.address}/market_chart?vs_currency=usd&days=365`;
  }
  const { status, json } = await fetchJson(url);
  if (status === 429) return { error: "coingecko_rate_limited" };
  if (status !== 200 || !json || !Array.isArray(json.prices) || json.prices.length < 2) {
    return { error: json && json.error ? `coingecko: ${JSON.stringify(json.error).slice(0, 120)}` : `coingecko_http_${status}` };
  }
  // [[ts_ms, price], ...] — daily at 00:00 UTC, last point = now.
  return { prices: json.prices.map(([ts, p]) => [Number(ts), Number(p)]).filter(([, p]) => Number.isFinite(p)).sort((a, b) => a[0] - b[0]) };
}

function nearestAtOrBefore(prices, ts) {
  let best = null;
  for (const [t, p] of prices) {
    if (t <= ts) best = [t, p];
    else break;
  }
  return best;
}
function firstAtOrAfter(prices, ts) {
  for (const [t, p] of prices) {
    if (t >= ts) return [t, p];
  }
  return null;
}
function isoDate(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

function analyzeSeries(prices, nowPrice) {
  const last = prices[prices.length - 1];
  const lastTs = last[0];
  const now = typeof nowPrice === "number" ? nowPrice : last[1];

  // 7d: daily point nearest to 7 days before the last point.
  const p7 = nearestAtOrBefore(prices, lastTs - 7 * 86400000);

  // December 2026 window (Dec 1 00:00 UTC -> now).
  const dec1Ts = Date.UTC(2026, 11, 1);
  const decPts = prices.filter(([t]) => t >= dec1Ts);
  const dec1 = decPts.length ? decPts[0] : null;
  let decHigh = null;
  let decLow = null;
  for (const [, p] of decPts) {
    if (decHigh === null || p > decHigh) decHigh = p;
    if (decLow === null || p < decLow) decLow = p;
  }
  if (now > decHigh) decHigh = now;
  if (decLow === null || now < decLow) decLow = now;

  // YTD: Jan 1 2026 00:00 UTC -> now.
  const jan1 = firstAtOrAfter(prices, Date.UTC(2026, 0, 1));

  // Prior Decembers inside the 365-day window: only Dec 2025, partial
  // (series starts Dec 7, 2025 — Dec 1-6 2025 is beyond the free tier).
  const priorDecembers = [];
  const dec2025 = prices.filter(([t]) => t >= Date.UTC(2025, 11, 1) && t < Date.UTC(2026, 0, 1));
  if (dec2025.length >= 2) {
    const from = dec2025[0];
    const to = dec2025[dec2025.length - 1];
    priorDecembers.push({
      year: 2025,
      return_pct: round2(pct(to[1], from[1])),
      coverage: "partial",
      from: isoDate(from[0]),
      to: isoDate(to[0]),
      note: "Free-tier history only reaches 365 days back (series starts Dec 7, 2025), so Dec 1-6, 2025 is not included. No earlier December is available on the free tier.",
    });
  }

  return {
    change_7d_pct: p7 ? round2(pct(now, p7[1])) : null,
    change_december_pct: dec1 ? round2(pct(now, dec1[1])) : null,
    change_ytd_pct: jan1 ? round2(pct(now, jan1[1])) : null,
    december_high_usd: decHigh,
    december_low_usd: decLow,
    december_window: {
      from: "2026-12-01",
      dec_1_price_usd: dec1 ? dec1[1] : null,
      points_in_window: decPts.length,
    },
    ytd_window: {
      from: "2026-01-01",
      jan_1_price_usd: jan1 ? jan1[1] : null,
    },
    prior_decembers: priorDecembers,
    series: {
      points: prices.length,
      first: isoDate(prices[0][0]),
      last: new Date(lastTs).toISOString(),
    },
  };
}

export async function checkCryptoYearEnd(tokensInput) {
  const started = Date.now();
  const deadline = started + TIME_BUDGET_MS;
  const notes = [];

  // Normalize: coin-id symbols, known Base symbols, or raw 0x Base
  // contracts (any Base contract CoinGecko lists will chart); deduped.
  const requested = [];
  const seen = new Set();
  for (const raw of tokensInput || []) {
    if (typeof raw !== "string") continue;
    const s = raw.trim();
    if (!s) continue;
    let req = null;
    if (isAddress(s)) {
      req = { label: ADDRESS_TO_SYMBOL[s.toLowerCase()] || s, address: s, coinId: null };
    } else {
      const sym = s.toUpperCase();
      if (COIN_IDS[sym]) {
        req = { label: sym, address: null, coinId: COIN_IDS[sym] };
      } else if (WELL_KNOWN[sym]) {
        req = { label: sym, address: WELL_KNOWN[sym].address, coinId: null };
      } else {
        requested.push({ label: s, address: null, coinId: null, error: `unknown symbol "${s}" — use a 0x Base contract address or one of: BTC, ETH, ${Object.keys(WELL_KNOWN).join(", ")}` });
        continue;
      }
    }
    const key = req.coinId ? `id:${req.coinId}` : `addr:${req.address.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    requested.push({ ...req, error: null });
  }

  const results = [];
  const missing = [];
  let rateLimited = false;

  for (const req of requested) {
    if (Date.now() > deadline) {
      missing.push({ token: req.label, reason: "time budget spent before pricing" });
      continue;
    }
    if (req.error) {
      missing.push({ token: req.label, reason: req.error });
      continue;
    }
    // Current price + 24h change.
    const cur = await cgCurrent(req);
    await sleep(CG_DELAY_MS);
    if (cur.error === "coingecko_rate_limited") rateLimited = true;
    // History series (365 days).
    let chart = null;
    if (Date.now() <= deadline) {
      chart = await cgChart(req);
      await sleep(CG_DELAY_MS);
      if (chart.error === "coingecko_rate_limited") rateLimited = true;
    }
    if (!chart || chart.error) {
      if (!cur.error) {
        // Chart failed but current price worked: report the price with
        // null windows rather than dropping the token entirely.
        results.push({
          symbol: req.label,
          address: req.address,
          price_usd: cur.price_usd,
          change_24h_pct: round2(cur.change_24h_pct),
          change_7d_pct: null,
          change_december_pct: null,
          change_ytd_pct: null,
          december_high_usd: null,
          december_low_usd: null,
          prior_decembers: [],
          december_window: null,
          ytd_window: null,
          series: null,
          note: `history unavailable (${chart ? chart.error : "time budget spent"}) — current price only`,
        });
      } else {
        missing.push({ token: req.label, address: req.address, reason: `current: ${cur.error}; history: ${chart ? chart.error : "not attempted"}` });
      }
      continue;
    }
    if (cur.error) {
      // Current-price call failed but the chart worked: use the chart's
      // last point as the price (it is the live price at fetch time).
      const lastPrice = chart.prices[chart.prices.length - 1][1];
      const a = analyzeSeries(chart.prices, lastPrice);
      results.push({
        symbol: req.label,
        address: req.address,
        price_usd: lastPrice,
        change_24h_pct: null,
        change_7d_pct: a.change_7d_pct,
        change_december_pct: a.change_december_pct,
        change_ytd_pct: a.change_ytd_pct,
        december_high_usd: a.december_high_usd,
        december_low_usd: a.december_low_usd,
        prior_decembers: a.prior_decembers,
        note: `current price from the chart's last point (simple/price failed: ${cur.error})`,
        december_window: a.december_window,
        ytd_window: a.ytd_window,
      });
      continue;
    }
    const a = analyzeSeries(chart.prices, cur.price_usd);
    results.push({
      symbol: req.label,
      address: req.address,
      price_usd: cur.price_usd,
      change_24h_pct: round2(cur.change_24h_pct),
      change_7d_pct: a.change_7d_pct,
      change_december_pct: a.change_december_pct,
      change_ytd_pct: a.change_ytd_pct,
      december_high_usd: a.december_high_usd,
      december_low_usd: a.december_low_usd,
      prior_decembers: a.prior_decembers,
      december_window: a.december_window,
      ytd_window: a.ytd_window,
      series: a.series,
    });
  }

  if (rateLimited) {
    notes.push("CoinGecko rate-limited a call (free tier ~5-15/min); affected tokens report what could be fetched and list the rest as missing.");
  }
  notes.push(
    "December window is Dec 1, 2026 00:00 UTC to now; YTD is Jan 1, 2026 to now; 7d change is computed from the daily chart series. December high/low are the extremes of the daily 00:00 UTC points plus the current price — intraday extremes within a day are not captured by the daily series. Prior Decembers: the CoinGecko free tier only reaches 365 days back, so only Dec 2025 is available and only from Dec 7 — it is labelled partial, and no earlier December is reported rather than invented.",
    "Prices are live at call time. This reports market performance; it is not investment advice and does not predict prices.",
  );

  return {
    ok: true,
    service: "benjiworks-crypto-year-end",
    price_usd: PRICE_USD,
    input: { tokens: requested.map((r) => r.label) },
    counts: { requested: requested.length, priced: results.length, missing: missing.length },
    as_of: new Date().toISOString(),
    tokens: results,
    missing,
    notes,
  };
}

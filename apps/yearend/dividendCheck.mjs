// Dividend Check — per-ticker dividend facts from stockanalysis.com's
// public dividend pages (keyless HTML fetch, no API key).
// Proof gate passed 2026-12-06 from this environment (see DIVIDEND-NOTES.md):
// SCHD/VYM/SPY/QQQ (ETF pages) and AAPL/MSFT (stock pages) all HTTP 200
// with an embedded structured blob: infoTable {yield, annual, exdiv,
// frequency} + history [{dt, amt, record, pay}] newest-first. TSLA
// (non-payer) returns infoTable all "n/a" + empty history — clean
// no-dividend shape. Unknown symbols 404. /stocks/<etf>/ 301-redirects
// to /etf/<etf>/, so try the stock path first (fetch follows redirects)
// and fall back to the ETF path on 404.
// The blob reports the LAST ex-div date — except when the next dividend
// is already announced, in which case history[0] is the FUTURE announced
// payment (MSFT: history[0] 2027-02-18, infoBox "the next ex-dividend
// date is Feb 18, 2027"). Rule: history rows dated after today are the
// announced next dividend; the latest row dated on/before today is the
// last paid one. next_ex_dividend_date is null when nothing future is
// announced — never invented. Nothing is invented: a ticker with no
// dividend data is reported {dividend: null, note} and a ticker the
// source cannot resolve is reported unavailable.

export const DIVIDEND_PRICE_USD = 0.002;
export const DEFAULT_TICKERS = ["SCHD", "VYM", "AAPL", "MSFT", "SPY", "QQQ"];
export const MAX_TICKERS = 10;

const SA_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const FETCH_TIMEOUT_MS = 7000;
const SYMBOL_RE = /^[A-Za-z0-9.^_-]{1,12}$/;

function parseMoney(s) {
  if (typeof s !== "string") return null;
  const t = s.trim().replace(/[$,]/g, "");
  if (t === "" || t.toLowerCase() === "n/a") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function parsePct(s) {
  if (typeof s !== "string") return null;
  const t = s.trim().replace(/[%]/g, "");
  if (t === "" || t.toLowerCase() === "n/a") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function parseText(s) {
  if (typeof s !== "string") return null;
  const t = s.trim();
  if (t === "" || t.toLowerCase() === "n/a") return null;
  return t;
}

async function fetchPage(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": SA_UA, Accept: "text/html" },
      signal: ctrl.signal,
      redirect: "follow",
    });
    if (!res.ok) return { ok: false, error: `stockanalysis_http_${res.status}` };
    return { ok: true, html: await res.text() };
  } catch (e) {
    return { ok: false, error: e && e.name === "AbortError" ? "timeout" : "fetch_failed" };
  } finally {
    clearTimeout(timer);
  }
}

// Extract infoTable + history from the embedded RSC data blob.
// The blob is a JS object literal (unquoted keys), so fields are pulled
// with targeted regexes instead of JSON.parse.
function parseDividendPage(html) {
  const ti = html.indexOf("infoTable:{");
  if (ti < 0) return { ok: false, error: "no_dividend_data_on_page" };
  const tableEnd = html.indexOf("}", ti);
  if (tableEnd < 0) return { ok: false, error: "no_dividend_data_on_page" };
  const table = html.slice(ti, tableEnd + 1);
  const field = (name) => {
    const m = table.match(new RegExp(name + ':"([^"]*)"'));
    return m ? m[1] : null;
  };
  const hi = html.indexOf("history:[{dt:", ti);
  const history = [];
  if (hi >= 0) {
    const arrEnd = html.indexOf("]", hi);
    const arr = arrEnd >= 0 ? html.slice(hi, arrEnd + 1) : "";
    const re = /\{dt:"([^"]+)",amt:"([^"]+)",dec:"[^"]*",record:"([^"]+)",pay:"([^"]+)"\}/g;
    let m;
    while ((m = re.exec(arr)) !== null) {
      history.push({ dt: m[1], amt: m[2], record: m[3], pay: m[4] });
    }
  } else if (html.indexOf("history:[]", ti) < 0) {
    return { ok: false, error: "no_dividend_data_on_page" };
  }
  return {
    ok: true,
    yieldPct: parsePct(field("yield")),
    annual: parseMoney(field("annual")),
    frequency: parseText(field("frequency")),
    history,
  };
}

async function checkOneTicker(symbol) {
  const lower = symbol.toLowerCase();
  const base = {
    symbol,
    dividend: null,
    dividend_yield_pct: null,
    annual_dividend_usd: null,
    frequency: null,
    last_ex_dividend_date: null,
    last_dividend_amount_usd: null,
    last_pay_date: null,
    next_ex_dividend_date: null,
    next_dividend_amount_usd: null,
    next_pay_date: null,
    source: "stockanalysis.com",
  };
  let fetched = await fetchPage(`https://stockanalysis.com/stocks/${lower}/dividend/`);
  if (!fetched.ok && fetched.error === "stockanalysis_http_404") {
    fetched = await fetchPage(`https://stockanalysis.com/etf/${lower}/dividend/`);
  }
  if (!fetched.ok) {
    return { ...base, note: `unavailable — stockanalysis.com returned ${fetched.error} for this ticker` };
  }
  const parsed = parseDividendPage(fetched.html);
  if (!parsed.ok) {
    return { ...base, note: `unavailable — ${parsed.error} (source page format may have changed)` };
  }
  if (parsed.history.length === 0) {
    return {
      ...base,
      dividend: null,
      dividend_yield_pct: parsed.yieldPct,
      annual_dividend_usd: parsed.annual,
      frequency: parsed.frequency,
      note: "No dividend history available for this ticker — it has never paid a dividend (stockanalysis.com).",
    };
  }
  // History is newest-first. Rows dated after today are announced future
  // payments; the latest row on/before today is the last paid one.
  const today = new Date().toISOString().slice(0, 10);
  const future = parsed.history.filter((r) => r.dt > today);
  const past = parsed.history.filter((r) => r.dt <= today);
  const next = future.length > 0 ? future[future.length - 1] : null;
  const last = past.length > 0 ? past[0] : null;
  return {
    ...base,
    dividend: true,
    dividend_yield_pct: parsed.yieldPct,
    annual_dividend_usd: parsed.annual,
    frequency: parsed.frequency,
    last_ex_dividend_date: last ? last.dt : null,
    last_dividend_amount_usd: last ? parseMoney(last.amt) : null,
    last_pay_date: last ? last.pay : null,
    next_ex_dividend_date: next ? next.dt : null,
    next_dividend_amount_usd: next ? parseMoney(next.amt) : null,
    next_pay_date: next ? next.pay : null,
    note:
      next !== null
        ? "Next ex-dividend date is announced on stockanalysis.com; last dividend is the most recent paid one."
        : "Next ex-dividend date is not announced yet on stockanalysis.com — only the last paid dividend is reported.",
  };
}

export function parseDividendInput(body) {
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
  return { ok: true, tickers, inputSource };
}

export async function checkDividend(body) {
  const parsed = parseDividendInput(body);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const results = await Promise.all(parsed.tickers.map((s) => checkOneTicker(s)));
  return {
    ok: true,
    tickers: results,
    input_source: parsed.inputSource,
    data_source:
      "stockanalysis.com public dividend pages (keyless HTML fetch at call time). The source reports the last ex-dividend date; a next ex-dividend date is reported only when the source has announced it. A ticker with no dividend history is reported with dividend null, never invented. Pages are fetched live per call; if the source blocks automated fetch or changes format, affected tickers report unavailable rather than fabricated data.",
    fetched_at: new Date().toISOString(),
  };
}

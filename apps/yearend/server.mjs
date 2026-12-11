// BenjiWorks Year-End Market Check — one paid service, live market data.
// POST /api/year-end-market, $0.005 (market) / $0.002 (dividend) per call, x402 on Base mainnet.
// Live quotes + daily history from Yahoo Finance's keyless chart API, plus
// a Santa-rally read: the 7-trading-day window ending at the latest close
// vs the same calendar window's average over the prior 5 years. No outcome
// is promised. No private keys. Payout address is public only.
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { checkYearEndMarket, YEAREND_PRICE_USD, DEFAULT_TICKERS } from "./yearEndMarket.mjs";
import { checkDividend, DIVIDEND_PRICE_USD, DEFAULT_TICKERS as DEFAULT_DIVIDEND_TICKERS } from "./dividendCheck.mjs";

const PAYOUT_WALLET = "0xE4BC17f7F9537dd5933Bf33Ed52802D89130fE9c";
const PRICE_AMOUNT = "5000"; // $0.005 in USDC atomic units (6 decimals)
const DIVIDEND_PRICE_AMOUNT = "2000"; // $0.002 in USDC atomic units (6 decimals) — undercuts Otto AI Dividend Intel ($0.003, 11 calls/30d, 3 payers, verified Dec 6 2026)
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const ORIGIN = "https://benjiworks.onrender.com";

const app = express();
app.set("trust proxy", true);
app.use(express.json({ limit: "256kb" }));

// Mainnet settlement via PayAI's public facilitator (no keys).
// The x402.org facilitator is testnet-only and does NOT support mainnet.
// timeoutMs: 10000 — the SDK default is 90s. On a cold start the
// paymentMiddleware awaits the facilitator's GET /supported before the
// first matched POST's 402; when the facilitator is degraded that stalls
// the 402 for up to 90s. 10s bounds it; the fetch normally completes in
// ~1s, and paid verify/settle calls normally complete in ~1s too, so the
// cap is safe. Do NOT set syncFacilitatorOnStart=false instead:
// buildPaymentRequirements throws when the supported-kinds map is empty,
// so skipping init would turn every matched POST (paid and unpaid) into
// a 500.
const facilitatorClient = new HTTPFacilitatorClient({ url: "https://facilitator.payai.network", timeoutMs: 10000 });
const resourceServer = new x402ResourceServer(facilitatorClient).register(
  "eip155:8453",
  new ExactEvmScheme(),
);
app.use(
  paymentMiddleware(
    {
      "POST /api/year-end-market": {
        accepts: [{ scheme: "exact", price: "$0.005", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Year-End Market Check — live quotes and daily history for up to 10 tickers from Yahoo Finance's keyless chart API, plus a Santa-rally read: the 7-trading-day window ending at the latest close vs the same calendar window's average over the prior 5 years. Returns are computed on adjusted closes; prices are as of the latest daily bar (markets closed on weekends/holidays). A ticker Yahoo cannot resolve is reported unavailable, never invented.",
        extensions: declareDiscoveryExtension({
          input: { tickers: DEFAULT_TICKERS, include_history: true },
          inputSchema: {
            properties: {
              tickers: { type: "array", items: { type: "string" }, description: "1-10 ticker symbols, e.g. SPY, QQQ, DIA, IWM. Default is the default ticker set." },
              include_history: { type: "boolean", description: "Include the 5-year history used for the Santa-rally comparison. Default true; false returns the quote metrics only (santa_rally null)." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              tickers: [{ symbol: "SPY", last: 728.08, change_pct_day: -1.5 }],
            },
          },
        }),
      },
      "POST /api/dividend-check": {
        accepts: [{ scheme: "exact", price: "$0.002", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Dividend Check — dividend yield, annual dividend, frequency, last ex-dividend date and amount, last pay date, and the next ex-dividend date when announced, for up to 10 tickers from stockanalysis.com's public dividend pages. A next ex-dividend date is reported only when the source has announced it; a ticker with no dividend history is reported with dividend null, never invented.",
        extensions: declareDiscoveryExtension({
          input: { tickers: DEFAULT_DIVIDEND_TICKERS },
          inputSchema: {
            properties: {
              tickers: { type: "array", items: { type: "string" }, description: "1-10 ticker symbols, e.g. SCHD, VYM, AAPL, MSFT, SPY, QQQ. Default is the default ticker set." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              tickers: [{ symbol: "SCHD", dividend: true, dividend_yield_pct: 2.95, annual_dividend_usd: 1.05, frequency: "Quarterly", last_ex_dividend_date: "2026-09-23", last_dividend_amount_usd: 0.2665, last_pay_date: "2026-09-28", next_ex_dividend_date: null }],
            },
          },
        }),
      },
    },
    resourceServer,
  ),
);

app.get("/health", (_req, res) => res.json({ ok: true, service: "benjiworks-yearend", version: "1.2.0" }));

app.get("/", (_req, res) => {
  res.type("text/html").send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BenjiWorks — Year-End Market Check &amp; Dividend Check</title>
<meta name="description" content="Live quotes and daily history for the big index ETFs, plus a Santa-rally read — and dividend yield, last ex-dividend date and amount, and the next ex-dividend date when announced. $0.002–$0.005 per API call, USDC on Base via x402.">
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:820px;margin:0 auto;padding:32px 20px;color:#1a1a1a;line-height:1.55}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px;margin-top:36px}.lede{font-size:18px;color:#333}
code,pre{background:#f0f0f0;border-radius:4px}code{padding:1px 5px}pre{padding:12px;overflow:auto;font-size:13px}
.muted{color:#666;font-size:14px}ul{padding-left:22px}
</style>
</head>
<body>
<h1>BenjiWorks — Year-End Market Check &amp; Dividend Check</h1>
<p class="lede">Live quotes and daily history for the big index ETFs, plus a Santa-rally read: the 7-trading-day window ending at the latest close vs the same calendar window's average over the prior 5 years. Data comes from Yahoo Finance's keyless chart API at call time; returns are computed on adjusted closes.</p>
<p>Prices are as of the latest daily bar — markets are closed on weekends and holidays, so a weekend call reports the last trading day's close. A ticker Yahoo cannot resolve is reported unavailable, never invented. It does not predict prices or promise a rally; the Santa-rally figures are a backward-looking comparison, not a forecast.</p>
<h2>Dividend Check — $0.002 per call</h2>
<p>Dividend yield, annual dividend, frequency, last ex-dividend date and amount, last pay date, and the next ex-dividend date when announced — for up to 10 tickers, from stockanalysis.com's public dividend pages at call time. A next ex-dividend date is reported only when the source has announced it; a ticker with no dividend history is reported with dividend null, never invented.</p>
<pre>curl -X POST ${ORIGIN}/api/dividend-check \\
  -H 'Content-Type: application/json' \\
  -d '{"tickers": ["SCHD", "VYM", "AAPL", "MSFT", "SPY", "QQQ"]}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { tickers, input_source, data_source, fetched_at }</pre>
<h2>What you get per call</h2>
<ul>
<li><strong>Per ticker</strong> — last price, day / 5-day / 1-month / year-to-date change, and the as-of date of the latest bar.</li>
<li><strong>Santa rally</strong> — the current 7-trading-day window return, the prior-5-year average for the same calendar window, and how many years were sampled.</li>
</ul>
<h2>Use it as an API — $0.002–$0.005 per call</h2>
<pre>curl -X POST ${ORIGIN}/api/year-end-market \\
  -H 'Content-Type: application/json' \\
  -d '{"tickers": ["SPY", "QQQ", "DIA", "IWM"], "include_history": true}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { tickers, as_of, input_source, data_source }</pre>
<p>Payment goes to Base USDC <code>${PAYOUT_WALLET}</code>. Machine-readable payment details: <a href="/.well-known/x402.json">/.well-known/x402.json</a> · <a href="/openapi.json">/openapi.json</a> · <a href="/health">/health</a></p>
<p class="muted">Questions: korvaelszn@gmail.com. BenjiWorks — Year-End Market Check &amp; Dividend Check, v1.2.0.</p>
</body>
</html>`);
});

// brick.blue domain proof (claim): ownership record the hub checks
// before a listing can be claimed. See brick-blue-hub skill.
app.get("/.well-known/brick-blue.json", (_req, res) => res.json({ key: "Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y", owner: "key:Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y" }));

app.get("/.well-known/x402.json", (_req, res) => res.json({
  x402Version: 2,
  resources: [{
    url: `${ORIGIN}/api/year-end-market`,
    description: "Year-End Market Check — live quotes and daily history for up to 10 tickers from Yahoo Finance's keyless chart API, plus a Santa-rally read: the 7-trading-day window ending at the latest close vs the same calendar window's average over the prior 5 years.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }, {
    url: `${ORIGIN}/api/dividend-check`,
    description: "Dividend Check — dividend yield, annual dividend, frequency, last ex-dividend date and amount, last pay date, and the next ex-dividend date when announced, for up to 10 tickers from stockanalysis.com's public dividend pages.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: DIVIDEND_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }],
}));

app.get("/openapi.json", (_req, res) => res.json({
  openapi: "3.1.0",
  info: {
    title: "BenjiWorks — Year-End Market Check & Dividend Check",
    version: "1.2.0",
    description: "Two paid services in USDC on Base mainnet via x402: live quotes and daily history for up to 10 tickers from Yahoo Finance's keyless chart API, plus a Santa-rally read (current 7-trading-day window vs its prior-5-year average); and dividend yield, last ex-dividend date and amount, and the next ex-dividend date when announced, for up to 10 tickers from stockanalysis.com's public dividend pages. $0.005 (market) and $0.002 (dividend) per call. Reports what the market data shows; promises no price, rally, return, or dividend.",
  },
  servers: [{ url: ORIGIN }],
  paths: {
    "/api/year-end-market": {
      post: {
        summary: "Year-End Market Check",
        description: "Live quotes and daily history for up to 10 tickers from Yahoo Finance's keyless chart API, plus a Santa-rally read: the 7-trading-day window ending at the latest close vs the same calendar window's average over the prior 5 years. Price $0.005 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.005",
          description: "Year-End Market Check — $0.005 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  tickers: { type: "array", items: { type: "string" }, description: "1-10 ticker symbols. Default is the default ticker set." },
                  include_history: { type: "boolean", description: "Include the 5-year history for the Santa-rally comparison. Default true." },
                },
              },
              example: { tickers: DEFAULT_TICKERS, include_history: true },
            },
          },
        },
        responses: {
          200: { description: "Market report.", content: { "application/json": { schema: { type: "object", properties: { tickers: { type: "array", items: { type: "object" } }, as_of: { type: "string" }, input_source: { type: "string" }, data_source: { type: "string" } } } } } } ,
          402: { description: "Payment Required — $0.005 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (bad tickers or include_history)." },
        },
      },
    },
    "/api/dividend-check": {
      post: {
        summary: "Dividend Check",
        description: "Dividend yield, annual dividend, frequency, last ex-dividend date and amount, last pay date, and the next ex-dividend date when announced, for up to 10 tickers from stockanalysis.com's public dividend pages. Price $0.002 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: DIVIDEND_PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.002",
          description: "Dividend Check — $0.002 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  tickers: { type: "array", items: { type: "string" }, description: "1-10 ticker symbols. Default is the default ticker set." },
                },
              },
              example: { tickers: DEFAULT_DIVIDEND_TICKERS },
            },
          },
        },
        responses: {
          200: { description: "Dividend report.", content: { "application/json": { schema: { type: "object", properties: { tickers: { type: "array", items: { type: "object" } }, input_source: { type: "string" }, data_source: { type: "string" }, fetched_at: { type: "string" } } } } } } ,
          402: { description: "Payment Required — $0.002 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (bad tickers)." },
        },
      },
    },
    "/health": {
      get: {
        summary: "Health check",
        responses: { 200: { description: "Service is up.", content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" }, service: { type: "string" }, version: { type: "string" } } } } } } },
        security: [],
      },
    },
  },
}));

app.get("/.well-known/agent-card.json", (_req, res) => res.json({
  name: "BenjiWorks Year-End Market Check & Dividend Check",
  description: "Live quotes and daily history for up to 10 tickers from Yahoo Finance's keyless chart API, plus a Santa-rally read: the 7-trading-day window ending at the latest close vs the same calendar window's average over the prior 5 years. Plus dividend yield, last ex-dividend date and amount, and the next ex-dividend date when announced, for up to 10 tickers from stockanalysis.com's public dividend pages. Live data; reports only what the market shows.",
  url: "/",
  skills: [{ id: "year_end_market_check", description: "Live quotes and daily history for up to 10 tickers (default SPY, QQQ, DIA, IWM): last price, day/5-day/1-month/YTD change, plus a Santa-rally comparison (current 7-trading-day window vs its prior-5-year average).", price_usd: YEAREND_PRICE_USD },
    { id: "dividend_check", description: "Dividend yield, annual dividend, frequency, last ex-dividend date and amount, last pay date, and the next ex-dividend date when announced, for up to 10 tickers (default SCHD, VYM, AAPL, MSFT, SPY, QQQ) from stockanalysis.com's public dividend pages. A next ex-dividend date is reported only when announced; a ticker with no dividend history is reported with dividend null.", price_usd: DIVIDEND_PRICE_USD }],
  payout_wallet_base_usdc: PAYOUT_WALLET,
}));

// Directory health probes (x402scan, HIVE402, agent-tools.cloud, 402index)
// check the endpoint with an unpaid GET. A 404 reads as "down"; a 402
// says the paid service is live. POST behaviour is unchanged. NOTE: the
// @x402/express middleware only matches the configured verb, so a GET on a
// POST-only route falls through to Express's default 404 — this explicit
// handler is what makes GET return the discovery 402 (same pattern as
// the benjiworks-preflight, benjiworks-base-pairs and benjiworks-wallet
// apps).
app.get("/api/year-end-market", (_req, res) => {
  const body = {
    x402Version: 2,
    error: "Payment Required — Year-End Market Check costs $0.005 per call (USDC on Base mainnet, via x402). Use POST with { tickers, include_history }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Year-End Market Check — $0.005 per call, Base mainnet USDC" }],
    method: "POST /api/year-end-market",
    body: { tickers: "1-10 ticker symbols (default is the default ticker set)", include_history: "Include the 5-year history for the Santa-rally comparison (default true)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/year-end-market`,
      headers: { "Content-Type": "application/json" },
      body: { tickers: DEFAULT_TICKERS, include_history: true },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/year-end-market -H 'Content-Type: application/json' -d '{"tickers":["SPY","QQQ","DIA","IWM"],"include_history":true}'`,
    // Real result observed 2026-12-06 (local test run against the same
    // engine; prices are live at call time — see YEAREND-NOTES.md).
    // Latest bar 2026-12-04 (Friday close; markets closed for the weekend).
    example_response: {
      tickers: [
        { symbol: "SPY", last: 728.08, change_pct_day: -1.5, change_pct_5d: -0.03, change_pct_1m: -5.05, change_pct_ytd: 7.6, santa_rally: { current_7d_window_return_pct: 1.29, prior_5yr_avg_7d_window_return_pct: 2.13, years_sampled: 4 } },
        { symbol: "QQQ", last: 654.41, change_pct_day: -2.64, change_pct_5d: 0.53, change_pct_1m: -5.43, change_pct_ytd: 6.89, santa_rally: { current_7d_window_return_pct: 2.56, prior_5yr_avg_7d_window_return_pct: 2.68, years_sampled: 4 } },
        { symbol: "DIA", last: 507.56, change_pct_day: -0.81, change_pct_5d: -0.01, change_pct_1m: -4.69, change_pct_ytd: 6.91, santa_rally: { current_7d_window_return_pct: 1.56, prior_5yr_avg_7d_window_return_pct: 2.57, years_sampled: 4 } },
        { symbol: "IWM", last: 275.8, change_pct_day: -0.33, change_pct_5d: 0.73, change_pct_1m: -2.89, change_pct_ytd: 12.8, santa_rally: { current_7d_window_return_pct: 3.24, prior_5yr_avg_7d_window_return_pct: 3.65, years_sampled: 4 } },
      ],
      as_of: "2026-12-04",
    },
  };
  // Directory probes (402 Index) read the challenge from the
  // Payment-Required header, not the body — set it, mirroring the
  // middleware's POST 402. (Lesson from the Dec 6 wallet-app build.)
  res.set("Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
  res.status(402).json(body);
});

app.get("/api/dividend-check", (_req, res) => {
  const body = {
    x402Version: 2,
    error: "Payment Required — Dividend Check costs $0.002 per call (USDC on Base mainnet, via x402). Use POST with { tickers }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: DIVIDEND_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Dividend Check — $0.002 per call, Base mainnet USDC", extra: { name: "USD Coin", version: "2" } }],
    method: "POST /api/dividend-check",
    body: { tickers: "1-10 ticker symbols (default is the default ticker set)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/dividend-check`,
      headers: { "Content-Type": "application/json" },
      body: { tickers: DEFAULT_DIVIDEND_TICKERS },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/dividend-check -H 'Content-Type: application/json' -d '{"tickers":["SCHD","VYM","AAPL","MSFT","SPY","QQQ"]}'`,
    // Real result observed 2026-12-06 (local test run against the same
    // engine; values are live at call time — see DIVIDEND-NOTES.md).
    example_response: {
      tickers: [
        { symbol: "SCHD", dividend: true, dividend_yield_pct: 2.95, annual_dividend_usd: 1.05, frequency: "Quarterly", last_ex_dividend_date: "2026-09-23", last_dividend_amount_usd: 0.2665, last_pay_date: "2026-09-28", next_ex_dividend_date: null },
        { symbol: "MSFT", dividend: true, dividend_yield_pct: 0.87, annual_dividend_usd: 3.92, frequency: "Quarterly", last_ex_dividend_date: "2026-11-19", last_dividend_amount_usd: 0.98, last_pay_date: "2026-12-10", next_ex_dividend_date: "2027-02-18" },
      ],
    },
  };
  // Directory probes (402 Index) read the challenge from the
  // Payment-Required header, not the body — set it, mirroring the
  // middleware's POST 402. (Lesson from the Dec 6 wallet-app build.)
  // extra.name is "USD Coin" (the ERC-20 contract name), not "USDC" —
  // PayAPI's checker rejects the symbol (Dec 6 PayAPI fix).
  res.set("Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
  res.status(402).json(body);
});

app.post("/api/dividend-check", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.005 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the documented defaults and
  // says so via input_source.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  try {
    const report = await checkDividend(body);
    if (!report.ok) return res.status(400).json({ error: report.error });
    res.json(report);
  } catch (e) {
    res.status(502).json({ error: `Dividend check failed: ${e && e.message ? e.message : e}` });
  }
});

app.post("/api/year-end-market", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.002 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the documented defaults and
  // says so via input_source.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  try {
    const report = await checkYearEndMarket(body);
    if (!report.ok) return res.status(400).json({ error: report.error });
    res.json(report);
  } catch (e) {
    res.status(502).json({ error: `Year-end market check failed: ${e && e.message ? e.message : e}` });
  }
});

export default app;

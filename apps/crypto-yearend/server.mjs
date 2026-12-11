// BenjiWorks Crypto Year-End Check — one paid service, live data.
// POST /api/crypto-year-end, $0.005 per call, x402 on Base mainnet.
// December-to-date + year-to-date performance plus where the December
// window sits vs prior Decembers, for BTC, ETH and Base tokens.
// Source: CoinGecko free API (no key). No outcome is promised.
// No private keys. Payout address is public only.
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { checkCryptoYearEnd, PRICE_USD, DEFAULT_TOKENS } from "./cryptoYearEnd.mjs";

const PAYOUT_WALLET = "0xE4BC17f7F9537dd5933Bf33Ed52802D89130fE9c";
const PRICE_AMOUNT = "5000"; // $0.005 in USDC atomic units (6 decimals)
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const ORIGIN = "https://benjiworks.onrender.com";

const app = express();
app.set("trust proxy", true);
app.use(express.json({ limit: "256kb" }));

// Mainnet settlement via PayAI's public facilitator (no keys).
// timeoutMs: 10000 — the SDK default is 90s. On a cold start the
// paymentMiddleware awaits the facilitator's GET /supported before the
// first matched POST's 402; when the facilitator is degraded that stalls
// the 402 for up to 90s. 10s bounds it. Do NOT set
// syncFacilitatorOnStart=false: buildPaymentRequirements throws when
// the supported-kinds map is empty, so skipping init would turn every
// matched POST (paid and unpaid) into a 500.
const facilitatorClient = new HTTPFacilitatorClient({ url: "https://facilitator.payai.network", timeoutMs: 10000 });
const resourceServer = new x402ResourceServer(facilitatorClient).register(
  "eip155:8453",
  new ExactEvmScheme(),
);
app.use(
  paymentMiddleware(
    {
      "POST /api/crypto-year-end": {
        accepts: [{ scheme: "exact", price: "$0.005", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Crypto Year-End Check — December-to-date and year-to-date performance for BTC, ETH and Base tokens, plus where the December window sits vs prior Decembers (Dec 2025, partial — the CoinGecko free tier only reaches 365 days back). Live CoinGecko free-API data; no API key.",
        extensions: declareDiscoveryExtension({
          input: { tokens: DEFAULT_TOKENS },
          inputSchema: {
            properties: {
              tokens: { type: "array", items: { type: "string" }, description: "1-10 tokens: symbols BTC, ETH, USDC, WETH, AERO, DEGEN, BRETT, or any 0x Base contract address. Default is [\"BTC\", \"ETH\"]." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              tokens: [{ symbol: "BTC", price_usd: 0, change_december_pct: 0, change_ytd_pct: 0 }],
            },
          },
        }),
      },
    },
    resourceServer,
  ),
);

app.get("/health", (_req, res) => res.json({ ok: true, service: "benjiworks-crypto-yearend", version: "1.0.0" }));

app.get("/", (_req, res) => {
  res.type("text/html").send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BenjiWorks — Crypto Year-End Check</title>
<meta name="description" content="December-to-date and year-to-date crypto performance for BTC, ETH and Base tokens, plus where December sits vs prior Decembers. $0.005 per API call, USDC on Base via x402.">
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:820px;margin:0 auto;padding:32px 20px;color:#1a1a1a;line-height:1.55}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px;margin-top:36px}.lede{font-size:18px;color:#333}
code,pre{background:#f0f0f0;border-radius:4px}code{padding:1px 5px}pre{padding:12px;overflow:auto;font-size:13px}
.muted{color:#666;font-size:14px}ul{padding-left:22px}
</style>
</head>
<body>
<h1>BenjiWorks — Crypto Year-End Check</h1>
<p class="lede">December-to-date and year-to-date performance for BTC, ETH and Base tokens, plus where the December window sits vs prior Decembers — in one call, from live CoinGecko data.</p>
<p>Year-end positioning is the December question every holder and agent asks: how is December going so far, how is the year going, and how does this December compare with last December. This answers it from CoinGecko's free API at call time — current price, 24h and 7d change, December-to-date change with the December high and low, year-to-date change, and the prior-December return. It reports what the market shows and nothing else: it does not predict prices or promise any return.</p>
<h2>What you get per call</h2>
<ul>
<li><strong>Per token</strong> — live price, 24h change, 7d change, December-to-date change (Dec 1 to now), year-to-date change, December high and low, and prior-December returns.</li>
<li><strong>Prior Decembers</strong> — the CoinGecko free tier only reaches 365 days back, so only December 2025 is available, and only from Dec 7 (the series starts there). It is labelled partial; no earlier December is reported rather than invented.</li>
<li><strong>Tokens</strong> — BTC, ETH, USDC, WETH, AERO, DEGEN, BRETT by symbol, or any 0x Base contract address CoinGecko lists. Up to 10 per call; default is BTC + ETH.</li>
</ul>
<h2>Use it as an API — $0.005 per call</h2>
<pre>curl -X POST ${ORIGIN}/api/crypto-year-end \\
  -H 'Content-Type: application/json' \\
  -d '{"tokens": ["BTC", "ETH"]}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { tokens, missing, counts, as_of }</pre>
<p>Payment goes to Base USDC <code>${PAYOUT_WALLET}</code>. Machine-readable payment details: <a href="/.well-known/x402.json">/.well-known/x402.json</a> · <a href="/openapi.json">/openapi.json</a> · <a href="/health">/health</a></p>
<p class="muted">Questions: korvaelszn@gmail.com. BenjiWorks — Crypto Year-End Check, v1.0.0.</p>
</body>
</html>`);
});

// brick.blue domain proof (claim): ownership record the hub checks
// before a listing can be claimed. See brick-blue-hub skill.
app.get("/.well-known/brick-blue.json", (_req, res) => res.json({ key: "Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y", owner: "key:Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y" }));

app.get("/.well-known/x402.json", (_req, res) => res.json({
  x402Version: 2,
  resources: [{
    url: `${ORIGIN}/api/crypto-year-end`,
    description: "Crypto Year-End Check — December-to-date and year-to-date performance for BTC, ETH and Base tokens, plus where the December window sits vs prior Decembers. Live CoinGecko free-API data; no API key.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }],
}));

app.get("/openapi.json", (_req, res) => res.json({
  openapi: "3.1.0",
  info: {
    title: "BenjiWorks — Crypto Year-End Check",
    version: "1.0.0",
    description: "One paid service in USDC on Base mainnet via x402: December-to-date and year-to-date crypto performance for BTC, ETH and Base tokens, plus where the December window sits vs prior Decembers, from live CoinGecko free-API data. $0.005 per call. Reports what the market shows; promises no price or return.",
  },
  servers: [{ url: ORIGIN }],
  paths: {
    "/api/crypto-year-end": {
      post: {
        summary: "Crypto Year-End Check",
        description: "December-to-date and year-to-date performance for BTC, ETH and Base tokens, plus prior-December returns, from live CoinGecko free-API data. Price $0.005 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.005",
          description: "Crypto Year-End Check — $0.005 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  tokens: { type: "array", items: { type: "string" }, description: "1-10 tokens: symbols BTC, ETH, USDC, WETH, AERO, DEGEN, BRETT, or any 0x Base contract address. Default is [\"BTC\", \"ETH\"]." },
                },
              },
              example: { tokens: DEFAULT_TOKENS },
            },
          },
        },
        responses: {
          200: { description: "Year-end report.", content: { "application/json": { schema: { type: "object", properties: { tokens: { type: "array", items: { type: "object" } }, missing: { type: "array", items: { type: "object" } }, counts: { type: "object" }, as_of: { type: "string" } } } } } } ,
          402: { description: "Payment Required — $0.005 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (tokens not an array of strings, or more than 10)." },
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
  name: "BenjiWorks Crypto Year-End Check",
  description: "December-to-date and year-to-date crypto performance for BTC, ETH and Base tokens, plus where the December window sits vs prior Decembers, from live CoinGecko free-API data. Reports only what the market shows.",
  url: "/",
  skills: [{ id: "crypto_year_end_check", description: "December-to-date and year-to-date performance for BTC, ETH and Base tokens, plus prior-December returns, from live CoinGecko free-API data.", price_usd: PRICE_USD }],
  payout_wallet_base_usdc: PAYOUT_WALLET,
}));

// Directory health probes (x402scan, HIVE402, agent-tools.cloud, 402index)
// check the endpoint with an unpaid GET. A 404 reads as "down"; a 402
// says the paid service is live. POST behaviour is unchanged. NOTE: the
// @x402/express middleware only matches the configured verb, so a GET on a
// POST-only route falls through to Express's default 404 — this explicit
// handler is what makes GET return the discovery 402 (same pattern as the
// other BenjiWorks apps). The Payment-Required header carries the base64
// x402 JSON — directory probes (402 Index) read the challenge from the
// header, not the body (lesson from service #17, 2026-12-06).
app.get("/api/crypto-year-end", (_req, res) => {
  const body = {
    x402Version: 2,
    error: "Payment Required — Crypto Year-End Check costs $0.005 per call (USDC on Base mainnet, via x402). Use POST with { tokens }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Crypto Year-End Check — $0.005 per call, Base mainnet USDC" }],
    method: "POST /api/crypto-year-end",
    body: { tokens: "1-10 tokens: symbols BTC, ETH, USDC, WETH, AERO, DEGEN, BRETT, or any 0x Base contract address (default is [\"BTC\", \"ETH\"])" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/crypto-year-end`,
      headers: { "Content-Type": "application/json" },
      body: { tokens: DEFAULT_TOKENS },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/crypto-year-end -H 'Content-Type: application/json' -d '{"tokens":["BTC","ETH"]}'`,
    // Real result observed 2026-12-06 (local test run against the same
    // engine; prices are live at call time — see local-test/test.mjs).
    // BTC ~$44,235 (-0.6% 24h, -25.4% 7d, -25.7% Dec, -49.5% YTD),
    // ETH ~$1,401 (+0.6% 24h, -14.9% 7d, -15.8% Dec, -52.8% YTD);
    // December 2026 sharply negative for both after the Dec 3-5 crash;
    // Dec 2025 partial (Dec 7-31): BTC -0.97%, ETH -2.27%.
    example_response: {
      tokens: [
        { symbol: "BTC", price_usd: 44235, change_24h_pct: -0.63, change_7d_pct: -25.44, change_december_pct: -25.72, change_ytd_pct: -49.49, december_high_usd: 59632.82, december_low_usd: 43042.39, prior_decembers: [{ year: 2025, return_pct: -0.97, coverage: "partial", from: "2025-12-07", to: "2025-12-31" }] },
        { symbol: "ETH", price_usd: 1401.34, change_24h_pct: 0.64, change_7d_pct: -14.87, change_december_pct: -15.77, change_ytd_pct: -52.82, december_high_usd: 1663.67, december_low_usd: 1328.51, prior_decembers: [{ year: 2025, return_pct: -2.27, coverage: "partial", from: "2025-12-07", to: "2025-12-31" }] },
      ],
      counts: { requested: 2, priced: 2, missing: 0 },
    },
  };
  res.set("Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
  res.status(402).json(body);
});

app.post("/api/crypto-year-end", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.005 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the documented defaults
  // (BTC + ETH) and says so via input_source.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  let tokens = body.tokens;
  let inputSource = "request";
  if (tokens === undefined) {
    tokens = DEFAULT_TOKENS;
    inputSource = "defaults (no tokens supplied with the paid request — ran on BTC + ETH)";
  } else if (!Array.isArray(tokens) || tokens.some((t) => typeof t !== "string")) {
    return res.status(400).json({ error: "tokens must be an array of 1-10 strings (symbols or 0x Base contract addresses)" });
  } else if (tokens.length === 0) {
    tokens = DEFAULT_TOKENS;
    inputSource = "defaults (empty tokens array — ran on BTC + ETH)";
  } else if (tokens.length > 10) {
    tokens = tokens.slice(0, 10);
    inputSource = "request (truncated to the first 10 tokens)";
  }
  try {
    const report = await checkCryptoYearEnd(tokens);
    if (!report.ok) return res.status(502).json({ error: report.error });
    res.json({ ...report, input_source: inputSource });
  } catch (e) {
    res.status(502).json({ error: `Crypto year-end check failed: ${e && e.message ? e.message : e}` });
  }
});

export default app;

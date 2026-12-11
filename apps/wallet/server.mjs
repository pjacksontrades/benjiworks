// BenjiWorks Base wallet portfolio + Christmas delivery cutoff check +
// Holiday deals feed — three paid services, live data. POST
// /api/base-wallet-portfolio, POST /api/christmas-delivery and
// POST /api/holiday-deals, $0.01 per call each, x402 on Base mainnet.
// A live USD portfolio snapshot for any Base wallet, the last days to
// order/ship for delivery by Christmas, and today's hottest holiday
// deals with real prices from public deal feeds. No outcome is promised.
// No private keys. Payout address is public only.
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { checkWalletPortfolio, PRICE_USD, DEFAULT_WALLET } from "./walletPortfolio.mjs";
import { checkChristmasDelivery, CHRISTMAS_PRICE_USD, DEFAULT_RETAILERS, DEFAULT_DELIVER_BY } from "./christmasDelivery.mjs";
import { checkHolidayDeals, HOLIDAY_DEALS_PRICE_USD, DEFAULT_LIMIT } from "./holidayDeals.mjs";

const PAYOUT_WALLET = "0xE4BC17f7F9537dd5933Bf33Ed52802D89130fE9c";
const PRICE_AMOUNT = "10000"; // $0.01 in USDC atomic units (6 decimals)
const CHRISTMAS_PRICE_AMOUNT = "10000"; // $0.01 in USDC atomic units (6 decimals)
const HOLIDAY_DEALS_PRICE_AMOUNT = "10000"; // $0.01 in USDC atomic units (6 decimals)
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
// the 402 for up to 90s (logged 2026-11-29 17:45 + 17:59 PT as
// "Facilitator supported request timed out after 90000ms"). 10s bounds
// it; the fetch normally completes in ~1s, and paid verify/settle calls
// normally complete in ~1s too, so the cap is safe. Do NOT set
// syncFacilitatorOnStart=false instead: buildPaymentRequirements throws
// when the supported-kinds map is empty, so skipping init would turn
// every matched POST (paid and unpaid) into a 500.
const facilitatorClient = new HTTPFacilitatorClient({ url: "https://facilitator.payai.network", timeoutMs: 10000 });
const resourceServer = new x402ResourceServer(facilitatorClient).register(
  "eip155:8453",
  new ExactEvmScheme(),
);
app.use(
  paymentMiddleware(
    {
      "POST /api/base-wallet-portfolio": {
        accepts: [{ scheme: "exact", price: "$0.01", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Base Wallet Portfolio — a live USD portfolio snapshot for any Base wallet: native ETH plus ERC20 balances over a curated token list, each holding priced, total USD, and a value-weighted 24h change. Live on-chain data from free public Base RPC + CoinGecko free API; no API key.",
        extensions: declareDiscoveryExtension({
          input: { wallet: DEFAULT_WALLET },
          inputSchema: {
            properties: {
              wallet: { type: "string", description: "Base wallet address (0x + 40 hex characters). Default is the documented example wallet." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              totals: { total_usd: 0, priced_holdings_usd: 0 },
            },
          },
        }),
      },
      "POST /api/christmas-delivery": {
        accepts: [{ scheme: "exact", price: "$0.01", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Christmas Delivery Cutoff Check — the last days to order and ship for delivery by Christmas: the carriers' published ship-by tables (USPS live-scraped; UPS and FedEx from their published 2026 schedules, labelled fallback) plus each requested retailer's own published position live-scraped from its holiday help page. No retailer cutoff is invented: where a retailer publishes none, the response says so.",
        extensions: declareDiscoveryExtension({
          input: { retailers: DEFAULT_RETAILERS, deliver_by: DEFAULT_DELIVER_BY },
          inputSchema: {
            properties: {
              retailers: { type: "array", items: { type: "string" }, description: "Subset of [amazon, walmart, target, bestbuy, apple, nike]. Default is the default retailer set." },
              deliver_by: { type: "string", description: "Delivery target date YYYY-MM-DD. Default 2026-12-24." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              summary: { next_deadline: { what: "FedEx Ground Economy", date: "2026-12-15", days_left: 9 } },
            },
          },
        }),
      },
      "POST /api/holiday-deals": {
        accepts: [{ scheme: "exact", price: "$0.01", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Holiday Deals Feed — today's hottest holiday deals with real prices in one call: the DealNews hottest-deals frontpage (structured price + retailer per deal) or a Slickdeals community deal search for a specific item. Prices come from the public deal feeds themselves; a deal or a price is never invented, and a merchant is reported only when the feed names one.",
        extensions: declareDiscoveryExtension({
          input: { query: "airpods", limit: DEFAULT_LIMIT },
          inputSchema: {
            properties: {
              query: { type: "string", description: "Optional search string, e.g. \"airpods\" — searches Slickdeals deals for that item. Omit for today's hottest-deals frontpage." },
              limit: { type: "integer", description: "Max deals returned, 1-20. Default 10." },
              min_discount_pct: { type: "number", description: "Optional minimum discount percent, 0-90. Only deals with a known discount at or above it are returned." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              source: "dealnews-hotness",
              deals: [{ title: "Dell XPS 13.4\" 3K Touchscreen Laptop for $500 + free shipping", price: 500, merchant: "Best Buy" }],
            },
          },
        }),
      },
    },
    resourceServer,
  ),
);

app.get("/health", (_req, res) => res.json({ ok: true, service: "benjiworks-wallet", version: "1.2.0" }));

app.get("/", (_req, res) => {
  res.type("text/html").send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BenjiWorks — Base Wallet Portfolio</title>
<meta name="description" content="A live USD portfolio snapshot for any Base wallet: ETH plus ERC20 balances, each holding priced, total USD, and 24h change. $0.01 per API call, USDC on Base via x402.">
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:820px;margin:0 auto;padding:32px 20px;color:#1a1a1a;line-height:1.55}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px;margin-top:36px}.lede{font-size:18px;color:#333}
code,pre{background:#f0f0f0;border-radius:4px}code{padding:1px 5px}pre{padding:12px;overflow:auto;font-size:13px}
.muted{color:#666;font-size:14px}ul{padding-left:22px}
</style>
</head>
<body>
<h1>BenjiWorks — Base Wallet Portfolio</h1>
<p class="lede">A live USD portfolio snapshot for any Base wallet — native ETH plus ERC20 balances over a curated token list, each holding priced, total USD, and a value-weighted 24h change. Prices come from CoinGecko's free API for the largest holdings and from on-chain Uniswap V3 pools for the rest.</p>
<p>Live on-chain data, read from free public Base RPC at call time. No account, no API key. It reports what the chain and market show and nothing else: it does not predict prices, promise any holding has value or can be sold, or compute profit and loss (there is no cost basis — this is a snapshot, not a PnL statement). Holdings outside the curated token list are not shown, and holdings that cannot be priced are listed with their balance and contribute $0 to the total, so the total is a lower bound.</p>
<h2>What you get per call</h2>
<ul>
<li><strong>ETH balance</strong> — native ETH, priced at the WETH anchor.</li>
<li><strong>Token holdings</strong> — every nonzero balance in the scanned list, with balance, live USD price, USD value, 24h change where CoinGecko provides it, and the price source (CoinGecko or Uniswap V3).</li>
<li><strong>Unpriced holdings</strong> — balances that have no V3 pool and no CoinGecko listing, shown with balance only.</li>
<li><strong>Totals</strong> — total USD, value-weighted 24h change, and what share of the total that change covers.</li>
</ul>
<h2>Use it as an API — $0.01 per call</h2>
<pre>curl -X POST ${ORIGIN}/api/base-wallet-portfolio \\
  -H 'Content-Type: application/json' \\
  -d '{"wallet": "${DEFAULT_WALLET}"}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { wallet, eth, holdings, unpriced, totals, counts }</pre>
<p>Payment goes to Base USDC <code>${PAYOUT_WALLET}</code>. Machine-readable payment details: <a href="/.well-known/x402.json">/.well-known/x402.json</a> · <a href="/openapi.json">/openapi.json</a> · <a href="/health">/health</a></p>
<p class="muted">Questions: korvaelszn@gmail.com. BenjiWorks — Base Wallet Portfolio + Christmas Delivery Cutoff Check + Holiday Deals Feed, v1.2.0.</p>
<h2>Holiday Deals Feed — $0.01 per call</h2>
<p>Today's hottest holiday deals with real prices in one call: the DealNews hottest-deals frontpage (structured price + retailer per deal) or a Slickdeals community deal search for a specific item. Prices come from the public deal feeds themselves; a deal or a price is never invented, and a merchant is reported only when the feed names one.</p>
<pre>curl -X POST ${ORIGIN}/api/holiday-deals \\
  -H 'Content-Type: application/json' \\
  -d '{"query":"airpods","limit":5}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { query, source, fetched_at, deals, counts }</pre>
<h2>Christmas Delivery Cutoff Check — $0.01 per call</h2>
<p>The last days to order and ship for delivery by Christmas, in one call: the carriers' published ship-by tables (USPS live-scraped from usps.com; UPS and FedEx from their published 2026 schedules, labelled fallback) plus each requested retailer's own published position, live-scraped from its holiday help page. No retailer cutoff is invented: where a retailer publishes none, the response says so plainly.</p>
<pre>curl -X POST ${ORIGIN}/api/christmas-delivery \\
  -H 'Content-Type: application/json' \\
  -d '{"retailers": ["amazon", "walmart", "target", "bestbuy"], "deliver_by": "2026-12-24"}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { deliver_by, carriers, retailers, summary }</pre>
</body>
</html>`);
});

app.get("/.well-known/x402.json", (_req, res) => res.json({
  x402Version: 2,
  resources: [{
    url: `${ORIGIN}/api/base-wallet-portfolio`,
    description: "Base Wallet Portfolio — a live USD portfolio snapshot for any Base wallet: native ETH plus ERC20 balances over a curated token list, each holding priced, total USD, and a value-weighted 24h change.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }, {
    url: `${ORIGIN}/api/christmas-delivery`,
    description: "Christmas Delivery Cutoff Check — the last days to order and ship for delivery by Christmas: the carriers' published ship-by tables (USPS live-scraped; UPS and FedEx from their published 2026 schedules, labelled fallback) plus each requested retailer's own published position live-scraped from its holiday help page.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: CHRISTMAS_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }, {
    url: `${ORIGIN}/api/holiday-deals`,
    description: "Holiday Deals Feed — today's hottest holiday deals with real prices in one call: the DealNews hottest-deals frontpage (structured price + retailer per deal) or a Slickdeals community deal search for a specific item. Prices come from the public deal feeds themselves; a deal or a price is never invented.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: HOLIDAY_DEALS_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }],
}));

app.get("/openapi.json", (_req, res) => res.json({
  openapi: "3.1.0",
  info: {
    title: "BenjiWorks — Base Wallet Portfolio + Christmas Delivery Cutoff Check + Holiday Deals Feed",
    version: "1.2.0",
    description: "Three paid services in USDC on Base mainnet via x402: a live USD portfolio snapshot for any Base wallet, the last days to order/ship for delivery by Christmas, and today's hottest holiday deals with real prices from public deal feeds. $0.01 per call each. Reports what the chain, market, carriers, retailers and deal feeds show; promises no price, value, sale, or delivery date.",
  },
  servers: [{ url: ORIGIN }],
  paths: {
    "/api/base-wallet-portfolio": {
      post: {
        summary: "Base Wallet Portfolio",
        description: "Live USD portfolio snapshot for a Base wallet: native ETH plus ERC20 balances over a curated token list, each holding priced, total USD, and a value-weighted 24h change. Price $0.01 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.01",
          description: "Base Wallet Portfolio — $0.01 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  wallet: { type: "string", description: "Base wallet address (0x + 40 hex characters). Default is the documented example wallet." },
                },
              },
              example: { wallet: DEFAULT_WALLET },
            },
          },
        },
        responses: {
          200: { description: "Portfolio snapshot.", content: { "application/json": { schema: { type: "object", properties: { wallet: { type: "string" }, eth: { type: "object" }, holdings: { type: "array", items: { type: "object" } }, totals: { type: "object" }, counts: { type: "object" } } } } } } ,
          402: { description: "Payment Required — $0.01 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (wallet missing or not a 0x address)." },
        },
      },
    },
    "/api/christmas-delivery": {
      post: {
        summary: "Christmas Delivery Cutoff Check",
        description: "Last days to order and ship for delivery by Christmas: the carriers' published ship-by tables (USPS live-scraped; UPS and FedEx from their published 2026 schedules, labelled fallback) plus each requested retailer's own published position live-scraped from its holiday help page. Price $0.01 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: CHRISTMAS_PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.01",
          description: "Christmas Delivery Cutoff Check — $0.01 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  retailers: { type: "array", items: { type: "string" }, description: "Subset of [amazon, walmart, target, bestbuy, apple, nike]. Default is the default retailer set." },
                  deliver_by: { type: "string", description: "Delivery target date YYYY-MM-DD. Default 2026-12-24." },
                },
              },
              example: { retailers: DEFAULT_RETAILERS, deliver_by: DEFAULT_DELIVER_BY },
            },
          },
        },
        responses: {
          200: { description: "Cutoff report.", content: { "application/json": { schema: { type: "object", properties: { deliver_by: { type: "string" }, carriers: { type: "array", items: { type: "object" } }, retailers: { type: "array", items: { type: "object" } }, summary: { type: "object" } } } } } } ,
          402: { description: "Payment Required — $0.01 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (unknown retailer or bad deliver_by)." },
        },
      },
    },
    "/api/holiday-deals": {
      post: {
        summary: "Holiday Deals Feed",
        description: "Today's hottest holiday deals with real prices in one call: the DealNews hottest-deals frontpage (structured price + retailer per deal) or a Slickdeals community deal search for a specific item. Prices come from the public deal feeds themselves; a deal or a price is never invented. Price $0.01 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: HOLIDAY_DEALS_PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.01",
          description: "Holiday Deals Feed — $0.01 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  query: { type: "string", description: "Optional search string, e.g. \"airpods\" — searches Slickdeals deals for that item. Omit for today's hottest-deals frontpage." },
                  limit: { type: "integer", description: "Max deals returned, 1-20. Default 10." },
                  min_discount_pct: { type: "number", description: "Optional minimum discount percent, 0-90. Only deals with a known discount at or above it are returned." },
                },
              },
              example: { query: "airpods", limit: 5 },
            },
          },
        },
        responses: {
          200: { description: "Deals report.", content: { "application/json": { schema: { type: "object", properties: { query: { type: "string" }, source: { type: "string" }, deals: { type: "array", items: { type: "object" } }, counts: { type: "object" } } } } } } ,
          402: { description: "Payment Required — $0.01 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (bad query, limit, or min_discount_pct)." },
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
  name: "BenjiWorks Base Wallet Portfolio + Christmas Delivery Cutoff Check + Holiday Deals Feed",
  description: "A live USD portfolio snapshot for any Base wallet, the last days to order/ship for delivery by Christmas (carrier ship-by tables plus each retailer's own published position, live-scraped), and today's hottest holiday deals with real prices from public deal feeds. Live data; reports only what the sources show.",
  url: "/",
  skills: [{ id: "base_wallet_portfolio", description: "Live USD portfolio snapshot for a Base wallet address: ETH plus ERC20 balances, each holding priced, total USD, and value-weighted 24h change.", price_usd: PRICE_USD },
    { id: "christmas_delivery_cutoff", description: "Last days to order and ship for delivery by Christmas: carriers' published ship-by tables (USPS live-scraped; UPS/FedEx labelled fallback) plus each requested retailer's own published position live-scraped from its holiday help page.", price_usd: CHRISTMAS_PRICE_USD },
    { id: "holiday_deals_feed", description: "Today's hottest holiday deals with real prices in one call: the DealNews hottest-deals frontpage (structured price + retailer per deal) or a Slickdeals community deal search for a specific item. Prices come from the public deal feeds; a deal or a price is never invented.", price_usd: HOLIDAY_DEALS_PRICE_USD }],
  payout_wallet_base_usdc: PAYOUT_WALLET,
}));

// Directory health probes (x402scan, HIVE402, agent-tools.cloud, 402index)
// check the endpoint with an unpaid GET. A 404 reads as "down"; a 402
// says the paid service is live. POST behaviour is unchanged. NOTE: the
// @x402/express middleware only matches the configured verb, so a GET on a
// POST-only route falls through to Express's default 404 — this explicit
// handler is what makes GET return the discovery 402 (same pattern as
// the benjiworks-preflight and benjiworks-base-pairs apps).
app.get("/api/base-wallet-portfolio", (_req, res) => {
  const body = {
    x402Version: 2,
    error: "Payment Required — Base Wallet Portfolio costs $0.01 per call (USDC on Base mainnet, via x402). Use POST with { wallet }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Base Wallet Portfolio — $0.01 per call, Base mainnet USDC" }],
    method: "POST /api/base-wallet-portfolio",
    body: { wallet: "Base wallet address, 0x + 40 hex characters (default is the documented example wallet)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/base-wallet-portfolio`,
      headers: { "Content-Type": "application/json" },
      body: { wallet: DEFAULT_WALLET },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/base-wallet-portfolio -H 'Content-Type: application/json' -d '{"wallet":"${DEFAULT_WALLET}"}'`,
    // Real result observed live 2026-12-01 (local test run against the
    // same engine; totals are live at call time — see WALLET-NOTES.md).
    // vitalik.eth: $7,754.50 total, 29 nonzero holdings, 24 priced,
    // 5 unpriced; ETH 3.129 @ $1,679.25, DEGEN $1,928.08, WETH $471.40.
    example_response: {
      wallet: DEFAULT_WALLET,
      eth: { symbol: "ETH", balance: 3.1290081903643068, price_usd: 1679.25, value_usd: 5254.22, source: "uniswap-v3" },
      holdings: [
        { address: "0x4ed4E862860Bed51A9570b96d89aF5E1B0Efefed", symbol: "DEGEN", balance: 3000574.185146692, price_usd: 0.00064257, value_usd: 1928.08, source: "coingecko" },
        { address: "0x4200000000000000000000000000000000000006", symbol: "WETH", balance: 0.28072182675975166, price_usd: 1679.25, value_usd: 471.4, source: "coingecko" },
        { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "USDC", balance: 81.816095, price_usd: 0.999567, value_usd: 81.78, source: "coingecko" },
      ],
      totals: { total_usd: 7754.495050346908, priced_holdings_usd: 7754.495050346908, change_24h_pct: 1.6143295582810049, change_coverage_pct: 99.8986543053178 },
      counts: { tokens_scanned: 198, nonzero_holdings: 29, priced: 24, unpriced: 5 },
    },
  };
  // Directory probes (402 Index) read the challenge from the
  // Payment-Required header, not the body — set it, mirroring the
  // middleware's POST 402.
  res.set("Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
  res.status(402).json(body);
});

app.post("/api/base-wallet-portfolio", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.01 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the documented example wallet
  // and says so.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  let wallet = body.wallet;
  let inputSource = "request";
  if (wallet === undefined) {
    wallet = DEFAULT_WALLET;
    inputSource = "defaults (no wallet supplied with the paid request — ran on the documented example wallet)";
  } else if (typeof wallet !== "string" || !wallet.trim()) {
    return res.status(400).json({ error: "wallet must be a Base wallet address (0x + 40 hex characters)" });
  }
  try {
    const report = await checkWalletPortfolio(wallet);
    if (!report.ok) return res.status(502).json({ error: report.error });
    res.json({ ...report, input_source: inputSource });
  } catch (e) {
    res.status(502).json({ error: `Wallet portfolio lookup failed: ${e && e.message ? e.message : e}` });
  }
});

// Same GET-402 pattern as /api/base-wallet-portfolio: the @x402/express
// middleware only matches the configured verb, so a GET on a POST-only
// route falls through to Express's default 404 without this handler.
app.get("/api/christmas-delivery", (_req, res) => {
  const body = {
    x402Version: 2,
    error: "Payment Required — Christmas Delivery Cutoff Check costs $0.01 per call (USDC on Base mainnet, via x402). Use POST with { retailers, deliver_by }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: CHRISTMAS_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Christmas Delivery Cutoff Check — $0.01 per call, Base mainnet USDC" }],
    method: "POST /api/christmas-delivery",
    body: { retailers: "Subset of [amazon, walmart, target, bestbuy, apple, nike] (default is the default retailer set)", deliver_by: "Delivery target date YYYY-MM-DD (default 2026-12-24)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/christmas-delivery`,
      headers: { "Content-Type": "application/json" },
      body: { retailers: DEFAULT_RETAILERS, deliver_by: DEFAULT_DELIVER_BY },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/christmas-delivery -H 'Content-Type: application/json' -d '{"retailers":["amazon","walmart","target","bestbuy"],"deliver_by":"2026-12-24"}'`,
    // Real result observed 2026-12-06 (local test run against the same
    // engine; dates are live at call time — see WALLET-NOTES.md).
    // Next deadline: FedEx Ground Economy Dec 15 (9 days out); USPS table
    // live-scraped (Ground Advantage / First-Class Dec 17, Priority Dec 18,
    // Express Dec 19); UPS + FedEx labelled fallback; retailers report
    // their own published position (Walmart: no delivery guarantee).
    example_response: {
      deliver_by: DEFAULT_DELIVER_BY,
      carriers: [
        { carrier: "usps", confidence: "live", services: [{ service: "USPS Ground Advantage", last_day_to_ship: "2026-12-17", status: "open", days_left: 11 }] },
        { carrier: "ups", confidence: "fallback", as_of: "2026-12-06", services: [{ service: "UPS Next Day Air", last_day_to_ship: "2026-12-23", status: "open", days_left: 17 }] },
      ],
      retailers: [
        { retailer: "walmart", confidence: "live", cutoffs: null, guarantees_delivery_by_christmas: false, note: "Walmart does not guarantee delivery by Friday, December 25, 2026." },
      ],
      summary: { next_deadline: { what: "FEDEX FedEx Ground Economy", date: "2026-12-15", days_left: 9 }, open: 13, passed: 0, today: 0 },
    },
  };
  // Directory probes (402 Index) read the challenge from the
  // Payment-Required header, not the body — set it, mirroring the
  // middleware's POST 402.
  res.set("Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
  res.status(402).json(body);
});

app.post("/api/christmas-delivery", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.01 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the documented defaults and
  // says so via input_source.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  try {
    const report = await checkChristmasDelivery(body);
    if (!report.ok) return res.status(400).json({ error: report.error });
    res.json(report);
  } catch (e) {
    res.status(502).json({ error: `Christmas delivery check failed: ${e && e.message ? e.message : e}` });
  }
});

// Same GET-402 pattern as the other two routes: the @x402/express
// middleware only matches the configured verb, so a GET on a POST-only
// route falls through to Express's default 404 without this handler.
app.get("/api/holiday-deals", (_req, res) => {
  const body = {
    x402Version: 2,
    error: "Payment Required — Holiday Deals Feed costs $0.01 per call (USDC on Base mainnet, via x402). Use POST with { query, limit, min_discount_pct }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: HOLIDAY_DEALS_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Holiday Deals Feed — $0.01 per call, Base mainnet USDC" }],
    method: "POST /api/holiday-deals",
    body: { query: "Optional search string, e.g. \"airpods\" — searches Slickdeals deals for that item (omit for today's hottest-deals frontpage)", limit: "Max deals returned, 1-20 (default 10)", min_discount_pct: "Optional minimum discount percent, 0-90" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/holiday-deals`,
      headers: { "Content-Type": "application/json" },
      body: { query: "airpods", limit: 5 },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/holiday-deals -H 'Content-Type: application/json' -d '{"query":"airpods","limit":5}'`,
    // Real result observed 2026-12-06 (local test run against the same
    // engine; deals are live at call time — see WALLET-NOTES.md).
    // Frontpage (DealNews hotness): Dell XPS 13.4" 3K Touchscreen Laptop
    // $500 at Best Buy; query "airpods" (Slickdeals search): AirPods Pro 3
    // $149 at Amazon, AirPods 5 $89 at Amazon, AirPods Max 2 $399 at Walmart.
    example_response: {
      query: "airpods",
      source: "slickdeals-search",
      fetched_at: "2026-12-06T09:37:22.587Z",
      deals: [
        { title: "Apple AirPods Pro 3 Wireless Earbuds w/ Active Noise Cancellation $149 @Amazon", price: 149, merchant: "Amazon", url: "https://slickdeals.net/f/20485518-apple-airpods-pro-3-wireless-earbuds-w-active-noise-cancellation-149-amazon", posted_at: "2026-12-06T07:42:57.000Z" },
        { title: "Apple AirPods 5 Wireless Earbuds with Active Noise Cancellation $89 @Amazon", price: 89, merchant: "Amazon", url: "https://slickdeals.net/f/20485512-apple-airpods-5-wireless-earbuds-with-active-noise-cancellation-89-amazon", posted_at: "2026-12-06T07:42:06.000Z" },
      ],
      counts: { found: 24, returned: 5, with_price: 24, with_discount: 0 },
    },
  };
  // Directory probes (402 Index) read the challenge from the
  // Payment-Required header, not the body — set it, mirroring the
  // middleware's POST 402.
  res.set("Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
  res.status(402).json(body);
});

app.post("/api/holiday-deals", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.01 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the documented defaults (today's
  // hottest-deals frontpage) and says so via input_source.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  try {
    const report = await checkHolidayDeals(body);
    if (!report.ok) return res.status(report.http || 400).json({ error: report.error });
    res.json(report);
  } catch (e) {
    res.status(502).json({ error: `Holiday deals lookup failed: ${e && e.message ? e.message : e}` });
  }
});

export default app;

// BenjiWorks Base on-chain data — three paid services, live on-chain data.
// POST /api/base-new-pairs, $0.02 per call, x402 on Base mainnet.
// POST /api/base-whale, $0.02 per call, x402 on Base mainnet.
// POST /api/base-token-price, $0.002 per call, x402 on Base mainnet.
// POST /api/base-token-risk, $0.01 per call, x402 on Base mainnet.
// New Uniswap V2 pairs + V3 pools, large USDC transfers, live
// token prices, and token risk scores on Base. No outcome is promised. No private keys.
// Payout address is public only.
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { checkBaseNewPairs, MAX_HOURS, MAX_LIMIT, DEFAULT_HOURS, DEFAULT_LIMIT } from "./baseNewPairs.mjs";
import { checkBaseWhales, MAX_HOURS as WHALE_MAX_HOURS, MAX_LIMIT as WHALE_MAX_LIMIT, DEFAULT_HOURS as WHALE_DEFAULT_HOURS, DEFAULT_LIMIT as WHALE_DEFAULT_LIMIT, MIN_MIN_USD, DEFAULT_MIN_USD, MAX_MIN_USD } from "./whaleWatcher.mjs";
import { checkTokenPrices, MAX_TOKENS, DEFAULT_TOKENS, PRICE_USD as TOKEN_PRICE_USD } from "./tokenPrice.mjs";
import { checkTokenRisk, PRICE_USD as RISK_PRICE_USD, DEFAULT_TOKEN as RISK_DEFAULT_TOKEN } from "./tokenRisk.mjs";

const PAYOUT_WALLET = "0xE4BC17f7F9537dd5933Bf33Ed52802D89130fE9c";
const PRICE_USD = 0.02;
const PRICE_AMOUNT = "20000"; // USDC atomic units (6 decimals)
const TOKEN_PRICE_AMOUNT = "2000"; // $0.002 in USDC atomic units (6 decimals)
const RISK_PRICE_AMOUNT = "10000"; // $0.01 in USDC atomic units (6 decimals)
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
      "POST /api/base-new-pairs": {
        accepts: [{ scheme: "exact", price: "$0.02", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Base New-Pair Tracker — new Uniswap V2 pairs and V3 pools created on Base in a window, with token symbol/name/decimals, block, age, and reserves/liquidity read at the creation block. Live on-chain data from free public Base RPC; no API key.",
        extensions: declareDiscoveryExtension({
          input: { hours: 1, limit: 20 },
          inputSchema: {
            properties: {
              hours: { type: "number", description: "Lookback window in hours, 1-24 (default 1). 1 hour is ~18,000 blocks." },
              limit: { type: "number", description: "Max pairs to return, 1-50 (default 20). Newest first." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              counts: { v2_pairs: 0, v3_pools: 2, total_found: 2, returned: 2 },
            },
          },
        }),
      },
      "POST /api/base-whale": {
        accepts: [{ scheme: "exact", price: "$0.02", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Base Whale Watcher — large USDC transfers on Base in a window, newest first, with from/to, amount, tx hash, block number and age. Live on-chain data from free public Base RPC; no API key.",
        extensions: declareDiscoveryExtension({
          input: { hours: 1, min_usd: 10000, limit: 20 },
          inputSchema: {
            properties: {
              hours: { type: "number", description: "Lookback window in hours, 1-24 (default 1). 1 hour is ~18,000 blocks." },
              min_usd: { type: "number", description: "Minimum transfer size in USD, 1000-10000000 (default 10000)." },
              limit: { type: "number", description: "Max transfers to return, 1-50 (default 20). Newest first." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              counts: { transfers_found: 5, returned: 5 },
            },
          },
        }),
      },
      "POST /api/base-token-price": {
        accepts: [{ scheme: "exact", price: "$0.002", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Base Token Price — live USD prices for Base tokens by contract address or well-known symbol (USDC, WETH, AERO, DEGEN, BRETT), with 24h change. CoinGecko free API with an on-chain Uniswap V3 fallback; no API key.",
        extensions: declareDiscoveryExtension({
          input: { tokens: ["USDC", "WETH"] },
          inputSchema: {
            properties: {
              tokens: { type: "array", description: "1-10 token contract addresses on Base, or well-known symbols: USDC, WETH, AERO, DEGEN, BRETT (default USDC + WETH)." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              counts: { requested: 2, priced: 2, missing: 0 },
            },
          },
        }),
      },
      "POST /api/base-token-risk": {
        accepts: [{ scheme: "exact", price: "$0.01", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Base Token Risk Check — a 0-100 risk score for a Base token by contract address, with every penalty itemised: mint/pause authority, Uniswap liquidity, top-holder concentration, LP lock, transfer probe, and age. Live on-chain data from free public Base RPC + CoinGecko free API; no API key.",
        extensions: declareDiscoveryExtension({
          input: { token: "BRETT" },
          inputSchema: {
            properties: {
              token: { type: "string", description: "Token contract address on Base, or a well-known symbol: USDC, WETH, AERO, DEGEN, BRETT (default BRETT)." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              score: 100,
              verdict: "LOW",
            },
          },
        }),
      },
    },
    resourceServer,
  ),
);

app.get("/health", (_req, res) => res.json({ ok: true, service: "benjiworks-base-pairs", version: "1.3.0" }));

app.get("/", (_req, res) => {
  res.type("text/html").send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BenjiWorks — Base On-Chain Data</title>
<meta name="description" content="New Uniswap V2 pairs and V3 pools, large USDC transfers, live token prices, and token risk scores on Base. $0.02 per API call ($0.002 for token prices, $0.01 for risk checks), USDC on Base via x402.">
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:820px;margin:0 auto;padding:32px 20px;color:#1a1a1a;line-height:1.55}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px;margin-top:36px}.lede{font-size:18px;color:#333}
code,pre{background:#f0f0f0;border-radius:4px}code{padding:1px 5px}pre{padding:12px;overflow:auto;font-size:13px}
.muted{color:#666;font-size:14px}ul{padding-left:22px}
</style>
</head>
<body>
<h1>BenjiWorks — Base On-Chain Data</h1>
<p class="lede">New Uniswap V2 pairs and V3 pools created on Base, large USDC transfers on Base, live USD prices for Base tokens, and 0-100 risk scores for Base tokens — token metadata, reserves, block number, age, amounts, prices, mint/pause authority, liquidity, holder concentration, and transferability, read live from the chain and market data.</p>
<p>Live on-chain data, read from free public Base RPC at call time. No account, no API key. It reports what the chain shows and nothing else: it does not predict prices, rank tokens, or promise any pair will trade, hold value, or be safe. A large transfer is not a buy, a sell, or a signal.</p>
<h2>What you get per call</h2>
<ul>
<li><strong>New pairs / pools</strong> in your window — newest first, up to 50.</li>
<li><strong>Token metadata</strong> — symbol, name, decimals for both tokens, read from the token contracts.</li>
<li><strong>Block + age</strong> — creation block number, block timestamp, age in seconds.</li>
<li><strong>Reserves / liquidity</strong> — V2 reserves or V3 liquidity, read at the creation block where the archive RPC allows it, otherwise at latest (each pair says which).</li>
<li><strong>Whale transfers</strong> — USDC transfers at or above your minimum (default $10,000, minimum $1,000), newest first, up to 50 — from, to, amount, tx hash, block number, age.</li>
<li><strong>Token prices</strong> — live USD price + 24h change for up to 10 Base tokens per call, by contract address or well-known symbol (USDC, WETH, AERO, DEGEN, BRETT). CoinGecko free API with an on-chain Uniswap V3 fallback.</li>
<li><strong>Token risk</strong> — a 0-100 score with every penalty itemised: mint/pause authority, Uniswap liquidity, top-holder concentration, V2 LP lock, a live transfer probe, and token age. A high score is not a safety guarantee — it reports what the chain shows.</li>
</ul>
<p class="muted">New-pair creation on Base is sparse — typically a few V3 pools per hour, rarely a V2 pair. An empty result for a 1-hour window is normal, not an error. A 24-hour window usually returns around ten pools. Whale transfers are frequent — a 1-hour window at the $10,000 default usually returns a full page.</p>
<h2>Use it as an API — $0.02 per call</h2>
<pre>curl -X POST ${ORIGIN}/api/base-new-pairs \\
  -H 'Content-Type: application/json' \\
  -d '{"hours": 1, "limit": 20}'
curl -X POST ${ORIGIN}/api/base-whale \\
  -H 'Content-Type: application/json' \\
  -d '{"hours": 1, "min_usd": 10000, "limit": 20}'
curl -X POST ${ORIGIN}/api/base-token-price \\
  -H 'Content-Type: application/json' \\
  -d '{"tokens": ["USDC", "WETH"]}'
curl -X POST ${ORIGIN}/api/base-token-risk \\
  -H 'Content-Type: application/json' \\
  -d '{"token": "BRETT"}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { counts, pairs } or { counts, transfers } or { counts, prices } or { score, verdict, findings }</pre>
<p>Payment goes to Base USDC <code>${PAYOUT_WALLET}</code>. Machine-readable payment details: <a href="/.well-known/x402.json">/.well-known/x402.json</a> · <a href="/openapi.json">/openapi.json</a> · <a href="/health">/health</a></p>
<p class="muted">Questions: korvaelszn@gmail.com. BenjiWorks — Base On-Chain Data, v1.3.0.</p>
</body>
</html>`);
});

app.get("/.well-known/x402.json", (_req, res) => res.json({
  x402Version: 2,
  resources: [{
    url: `${ORIGIN}/api/base-new-pairs`,
    description: "Base New-Pair Tracker — new Uniswap V2 pairs and V3 pools created on Base in a window, with token metadata and reserves/liquidity at the creation block.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }, {
    url: `${ORIGIN}/api/base-whale`,
    description: "Base Whale Watcher — large USDC transfers on Base in a window, newest first, with from/to, amount, tx hash, block number and age.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }, {
    url: `${ORIGIN}/api/base-token-price`,
    description: "Base Token Price — live USD prices for Base tokens by contract address or well-known symbol, with 24h change. CoinGecko free API with an on-chain Uniswap V3 fallback.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: TOKEN_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }, {
    url: `${ORIGIN}/api/base-token-risk`,
    description: "Base Token Risk Check — a 0-100 risk score for a Base token by contract address, with every penalty itemised: mint/pause authority, Uniswap liquidity, top-holder concentration, LP lock, transfer probe, and age.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: RISK_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }],
}));

app.get("/openapi.json", (_req, res) => res.json({
  openapi: "3.1.0",
  info: {
    title: "BenjiWorks — Base On-Chain Data",
    version: "1.3.0",
    description: "Four paid services in USDC on Base mainnet via x402: new Uniswap V2 pairs and V3 pools created on Base, large USDC transfers on Base, live token prices on Base, and token risk scores on Base. $0.02 per call each ($0.002 for token prices, $0.01 for risk checks). Reports what the chain and market show; promises no price, ranking, or safety.",
  },
  servers: [{ url: ORIGIN }],
  paths: {
    "/api/base-new-pairs": {
      post: {
        summary: "Base New-Pair Tracker",
        description: "Lists new Uniswap V2 pairs and V3 pools created on Base in the last N hours (1-24), newest first, up to 50. Price $0.02 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.02",
          description: "Base New-Pair Tracker — $0.02 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  hours: { type: "number", description: "Lookback window in hours, 1-24 (default 1)." },
                  limit: { type: "number", description: "Max pairs to return, 1-50 (default 20)." },
                },
              },
              example: { hours: 1, limit: 20 },
            },
          },
        },
        responses: {
          200: { description: "New-pair report.", content: { "application/json": { schema: { type: "object", properties: { counts: { type: "object" }, pairs: { type: "array", items: { type: "object" } } } } } } },
          402: { description: "Payment Required — $0.02 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (hours or limit out of range)." },
        },
      },
    },
    "/api/base-whale": {
      post: {
        summary: "Base Whale Watcher",
        description: "Lists large USDC transfers on Base in the last N hours (1-24), newest first, up to 50. Minimum transfer size in USD (default 10000, minimum 1000). Price $0.02 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.02",
          description: "Base Whale Watcher — $0.02 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  hours: { type: "number", description: "Lookback window in hours, 1-24 (default 1)." },
                  min_usd: { type: "number", description: "Minimum transfer size in USD, 1000-10000000 (default 10000)." },
                  limit: { type: "number", description: "Max transfers to return, 1-50 (default 20)." },
                },
              },
              example: { hours: 1, min_usd: 10000, limit: 20 },
            },
          },
        },
        responses: {
          200: { description: "Whale-transfer report.", content: { "application/json": { schema: { type: "object", properties: { counts: { type: "object" }, transfers: { type: "array", items: { type: "object" } } } } } } },
          402: { description: "Payment Required — $0.02 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (hours, min_usd or limit out of range)." },
        },
      },
    },
    "/api/base-token-price": {
      post: {
        summary: "Base Token Price",
        description: "Live USD prices for Base tokens by contract address or well-known symbol (USDC, WETH, AERO, DEGEN, BRETT), with 24h change, up to 10 tokens per call. CoinGecko free API with an on-chain Uniswap V3 fallback. Price $0.002 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: TOKEN_PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.002",
          description: "Base Token Price — $0.002 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  tokens: { type: "array", description: "1-10 token contract addresses on Base, or well-known symbols: USDC, WETH, AERO, DEGEN, BRETT (default USDC + WETH)." },
                },
              },
              example: { tokens: ["USDC", "WETH"] },
            },
          },
        },
        responses: {
          200: { description: "Token-price report.", content: { "application/json": { schema: { type: "object", properties: { counts: { type: "object" }, prices: { type: "array", items: { type: "object" } } } } } } },
          402: { description: "Payment Required — $0.002 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (tokens missing, empty, or over 10)." },
        },
      },
    },
    "/api/base-token-risk": {
      post: {
        summary: "Base Token Risk Check",
        description: "A 0-100 risk score for a Base token by contract address, with every penalty itemised: mint/pause authority, Uniswap liquidity, top-holder concentration, LP lock, transfer probe, and age. Price $0.01 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: RISK_PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.01",
          description: "Base Token Risk Check — $0.01 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  token: { type: "string", description: "Token contract address on Base, or a well-known symbol: USDC, WETH, AERO, DEGEN, BRETT (default BRETT)." },
                },
              },
              example: { token: "BRETT" },
            },
          },
        },
        responses: {
          200: { description: "Token-risk report.", content: { "application/json": { schema: { type: "object", properties: { score: { type: "number" }, verdict: { type: "string" }, findings: { type: "array", items: { type: "object" } } } } } } },
          402: { description: "Payment Required — $0.01 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (token missing or not a contract address)." },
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
  name: "BenjiWorks Base On-Chain Data",
  description: "New Uniswap V2 pairs and V3 pools created on Base, large USDC transfers on Base, live token prices on Base, and token risk scores on Base. Live on-chain and market data; reports only what the chain and market show.",
  url: "/",
  skills: [{ id: "base_new_pairs", description: "List new Uniswap V2/V3 pairs on Base in the last 1-24 hours, newest first, with token metadata and reserves/liquidity.", price_usd: PRICE_USD }, { id: "base_whale", description: "List large USDC transfers on Base in the last 1-24 hours, newest first, at or above a minimum USD amount, with from/to, amount, tx hash, block number and age.", price_usd: PRICE_USD }, { id: "base_token_price", description: "Live USD prices for Base tokens by contract address or well-known symbol (USDC, WETH, AERO, DEGEN, BRETT), with 24h change, up to 10 tokens per call. CoinGecko with an on-chain Uniswap V3 fallback.", price_usd: TOKEN_PRICE_USD }, { id: "base_token_risk", description: "A 0-100 risk score for a Base token by contract address, with every penalty itemised: mint/pause authority, Uniswap liquidity, top-holder concentration, LP lock, transfer probe, and age.", price_usd: RISK_PRICE_USD }],
  payout_wallet_base_usdc: PAYOUT_WALLET,
}));

// Directory health probes (x402scan, HIVE402, agent-tools.cloud, 402index)
// check the endpoint with an unpaid GET. A 404 reads as "down"; a 402
// says the paid service is live. POST behaviour is unchanged. NOTE: the
// @x402/express middleware only matches the configured verb, so a GET on a
// POST-only route falls through to Express's default 404 — this explicit
// handler is what makes GET return the discovery 402 (same pattern as
// the benjiworks-preflight app).
app.get("/api/base-new-pairs", (_req, res) => {
  res.status(402).json({
    x402Version: 2,
    error: "Payment Required — Base New-Pair Tracker costs $0.02 per call (USDC on Base mainnet, via x402). Use POST with { hours, limit }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Base New-Pair Tracker — $0.02 per call, Base mainnet USDC" }],
    method: "POST /api/base-new-pairs",
    body: { hours: "number 1-24 (default 1)", limit: "number 1-50 (default 20)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/base-new-pairs`,
      headers: { "Content-Type": "application/json" },
      body: { hours: 1, limit: 20 },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/base-new-pairs -H 'Content-Type: application/json' -d '{"hours":1,"limit":20}'`,
    // Real result observed live 2026-11-29 ~17:25 PT (1h window): 2 V3 pools,
    // 0 V2 pairs. Pair contents are live at call time.
    example_response: {
      counts: { v2_pairs: 0, v3_pools: 2, total_found: 2, returned: 2 },
      pairs: [
        { dex: "uniswap-v3", pair_address: "0x642723d39765699aea158ef71ce713ed5e5eaaab", token0: { address: "0x30457a1ab7cd796d6e55e4e5ba12e09f2283e856", symbol: "DUB", name: "The DUB Token", decimals: 18 }, token1: { address: "0x6985884c4392d348587b19cb9eaaf157f13271cd", symbol: "ZRO", name: "LayerZero", decimals: 18 }, block_number: 64052079, age: "16m ago", fee_tier: 3000 },
      ],
    },
  });
});

// Same pattern as /api/base-new-pairs above: the middleware only 402s
// the configured POST verb, so this explicit handler is what makes an
// unpaid GET return the discovery 402 for directory health probes.
app.get("/api/base-whale", (_req, res) => {
  res.status(402).json({
    x402Version: 2,
    error: "Payment Required — Base Whale Watcher costs $0.02 per call (USDC on Base mainnet, via x402). Use POST with { hours, min_usd, limit }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Base Whale Watcher — $0.02 per call, Base mainnet USDC" }],
    method: "POST /api/base-whale",
    body: { hours: "number 1-24 (default 1)", min_usd: "number 1000-10000000 (default 10000)", limit: "number 1-50 (default 20)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/base-whale`,
      headers: { "Content-Type": "application/json" },
      body: { hours: 1, min_usd: 10000, limit: 20 },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/base-whale -H 'Content-Type: application/json' -d '{"hours":1,"min_usd":10000,"limit":20}'`,
    // Real result observed live 2026-11-29 ~18:35 PT (1h window, min $10k,
    // limit 5): 5 whale transfers in 6.6s, 24,674 transfers scanned.
    // Transfer contents are live at call time.
    example_response: {
      counts: { transfers_found: 5, returned: 5 },
      transfers: [
        { from: "0x70687568bf32563af927a34057cf28c019e51921", to: "0xe7030be388b8e247abe0c9fa876673e83fbcbd3c", amount_usd: 420801.65, amount_atomic: "420801651658", token: "USDC", tx_hash: "0x5ff73d74807fee3e9c531ddb4ea3bc889439a1754083cecc28ad4a5b01d79cf2", block_number: 64077955, age: "6s ago" },
      ],
    },
  });
});

// Same pattern as the other two routes: the middleware only 402s the
// configured POST verb, so this explicit handler is what makes an
// unpaid GET return the discovery 402 for directory health probes.
app.get("/api/base-token-price", (_req, res) => {
  res.status(402).json({
    x402Version: 2,
    error: "Payment Required — Base Token Price costs $0.002 per call (USDC on Base mainnet, via x402). Use POST with { tokens }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: TOKEN_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Base Token Price — $0.002 per call, Base mainnet USDC" }],
    method: "POST /api/base-token-price",
    body: { tokens: "array of 1-10 token contract addresses on Base, or well-known symbols: USDC, WETH, AERO, DEGEN, BRETT (default USDC + WETH)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/base-token-price`,
      headers: { "Content-Type": "application/json" },
      body: { tokens: ["USDC", "WETH"] },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/base-token-price -H 'Content-Type: application/json' -d '{"tokens":["USDC","WETH"]}'`,
    // Real result observed live 2026-11-29 ~18:48 PT (CoinGecko):
    // USDC $0.999636 (-0.014% 24h), WETH $1669.37 (+1.59% 24h).
    // Prices are live at call time.
    example_response: {
      counts: { requested: 2, priced: 2, missing: 0 },
      prices: [
        { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "USDC", price_usd: 0.999636, price_change_24h_pct: -0.01434520604495445, source: "coingecko" },
        { address: "0x4200000000000000000000000000000000000006", symbol: "WETH", price_usd: 1669.37, price_change_24h_pct: 1.59422646043771, source: "coingecko" },
      ],
      missing: [],
    },
  });
});

// Same pattern as the other routes: the middleware only 402s the
// configured POST verb, so this explicit handler is what makes an
// unpaid GET return the discovery 402 for directory health probes.
app.get("/api/base-token-risk", (_req, res) => {
  res.status(402).json({
    x402Version: 2,
    error: "Payment Required — Base Token Risk Check costs $0.01 per call (USDC on Base mainnet, via x402). Use POST with { token }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: RISK_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Base Token Risk Check — $0.01 per call, Base mainnet USDC" }],
    method: "POST /api/base-token-risk",
    body: { token: "token contract address on Base, or a well-known symbol: USDC, WETH, AERO, DEGEN, BRETT (default BRETT)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/base-token-risk`,
      headers: { "Content-Type": "application/json" },
      body: { token: "BRETT" },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/base-token-risk -H 'Content-Type: application/json' -d '{"token":"BRETT"}'`,
    // Real result observed live 2026-11-30 ~10:00 PT (BRETT):
    // score 100 LOW, $825,805.98 Uniswap V3 liquidity across 6 pools,
    // no mint/pause, transfers work. Holder concentration was partial
    // (token deployed ~1010 days ago — history exceeds the scan budget).
    // Scores are live at call time; a fresh token the same morning
    // scored 30 CRITICAL (mint + pause restricted, $97.52 liquidity,
    // top-10 holders 93.29%).
    example_response: {
      score: 100,
      verdict: "LOW",
      token: { address: "0x532f27101965dd16442E59d40670FaF5eBB142E4", symbol: "BRETT", name: "Brett", decimals: 18 },
      checks: { mint: "absent", pause: "absent", transfer_probe: "transfers_work", liquidity_usd: 825805.98, lp_locked_pct: null, holders: null },
      findings: [],
      partial: true,
    },
  });
});

app.post("/api/base-new-pairs", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.02 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the defaults and says so.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  let hours = body.hours;
  let limit = body.limit;
  let inputSource = "request";
  if (!Number.isFinite(hours) || hours < 1 || hours > MAX_HOURS) {
    if (hours === undefined) { hours = DEFAULT_HOURS; } else {
      return res.status(400).json({ error: `hours must be a number between 1 and ${MAX_HOURS}` });
    }
  }
  if (!Number.isFinite(limit) || limit < 1 || limit > MAX_LIMIT) {
    if (limit === undefined) { limit = DEFAULT_LIMIT; } else {
      return res.status(400).json({ error: `limit must be a number between 1 and ${MAX_LIMIT}` });
    }
  }
  if (body.hours === undefined && body.limit === undefined) {
    inputSource = "defaults (no hours/limit supplied with the paid request)";
  }
  try {
    const report = await checkBaseNewPairs(hours, limit);
    if (!report.ok) return res.status(502).json({ error: report.error });
    res.json({ ...report, input_source: inputSource });
  } catch (e) {
    res.status(502).json({ error: `Base RPC failed: ${e && e.message ? e.message : e}` });
  }
});

app.post("/api/base-whale", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.02 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the defaults and says so.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  let hours = body.hours;
  let minUsd = body.min_usd;
  let limit = body.limit;
  let inputSource = "request";
  if (!Number.isFinite(hours) || hours < 1 || hours > WHALE_MAX_HOURS) {
    if (hours === undefined) { hours = WHALE_DEFAULT_HOURS; } else {
      return res.status(400).json({ error: `hours must be a number between 1 and ${WHALE_MAX_HOURS}` });
    }
  }
  if (!Number.isFinite(minUsd) || minUsd < MIN_MIN_USD || minUsd > MAX_MIN_USD) {
    if (minUsd === undefined) { minUsd = DEFAULT_MIN_USD; } else {
      return res.status(400).json({ error: `min_usd must be a number between ${MIN_MIN_USD} and ${MAX_MIN_USD}` });
    }
  }
  if (!Number.isFinite(limit) || limit < 1 || limit > WHALE_MAX_LIMIT) {
    if (limit === undefined) { limit = WHALE_DEFAULT_LIMIT; } else {
      return res.status(400).json({ error: `limit must be a number between 1 and ${WHALE_MAX_LIMIT}` });
    }
  }
  if (body.hours === undefined && body.min_usd === undefined && body.limit === undefined) {
    inputSource = "defaults (no hours/min_usd/limit supplied with the paid request)";
  }
  try {
    const report = await checkBaseWhales(hours, minUsd, limit);
    if (!report.ok) return res.status(502).json({ error: report.error });
    res.json({ ...report, input_source: inputSource });
  } catch (e) {
    res.status(502).json({ error: `Base RPC failed: ${e && e.message ? e.message : e}` });
  }
});

app.post("/api/base-token-price", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.002 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the defaults and says so.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  let tokens = body.tokens;
  let inputSource = "request";
  if (tokens === undefined) {
    tokens = DEFAULT_TOKENS;
    inputSource = "defaults (no tokens supplied with the paid request)";
  } else if (typeof tokens === "string") {
    tokens = [tokens];
  }
  if (!Array.isArray(tokens) || tokens.length < 1 || tokens.length > MAX_TOKENS) {
    return res.status(400).json({ error: `tokens must be an array of 1-${MAX_TOKENS} token contract addresses or well-known symbols (USDC, WETH, AERO, DEGEN, BRETT)` });
  }
  if (tokens.some((t) => typeof t !== "string" || !t.trim())) {
    return res.status(400).json({ error: "every token must be a non-empty string (contract address or symbol)" });
  }
  try {
    const report = await checkTokenPrices(tokens);
    if (!report.ok) return res.status(502).json({ error: report.error });
    res.json({ ...report, input_source: inputSource });
  } catch (e) {
    res.status(502).json({ error: `Token price lookup failed: ${e && e.message ? e.message : e}` });
  }
});

app.post("/api/base-token-risk", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.01 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the documented example (BRETT)
  // and says so.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  let token = body.token;
  let inputSource = "request";
  if (token === undefined) {
    token = RISK_DEFAULT_TOKEN;
    inputSource = "defaults (no token supplied with the paid request — ran on the documented example, BRETT)";
  } else if (typeof token !== "string" || !token.trim()) {
    return res.status(400).json({ error: "token must be a Base contract address (0x...) or a well-known symbol (USDC, WETH, AERO, DEGEN, BRETT)" });
  }
  try {
    const report = await checkTokenRisk(token);
    if (!report.ok) return res.status(502).json({ error: report.error });
    res.json({ ...report, input_source: inputSource });
  } catch (e) {
    res.status(502).json({ error: `Token risk check failed: ${e && e.message ? e.message : e}` });
  }
});

export default app;

// BenjiWorks demand-matched services (built Dec 12, 2026 from paid-
// demand research: crypto/on-chain data is the proven category).
// POST /api/base-chain-read, $0.002 per call, x402 on Base mainnet.
// POST /api/base-token-verdict, $0.01 per call, x402 on Base mainnet.
// POST /api/x402-seller-check, $0.005 per call, x402 on Base mainnet.
// Keyless substrates only: public Base RPC, Sourcify, DexScreener,
// CDP Bazaar discovery. No outcome promised. Payout address public.
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { chainRead, DEFAULT_ADDRESS } from "./chainRead.mjs";
import { tokenVerdict, DEFAULT_TOKEN as VERDICT_DEFAULT_TOKEN } from "./tokenVerdict.mjs";
import { sellerCheck, DEFAULT_QUERY } from "./sellerCheck.mjs";

const PAYOUT_WALLET = "0xE4BC17f7F9537dd5933Bf33Ed52802D89130fE9c";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const ORIGIN = "https://benjiworks.onrender.com";
const CHAIN_READ_AMOUNT = "2000"; // $0.002
const VERDICT_AMOUNT = "10000"; // $0.01
const SELLER_CHECK_AMOUNT = "5000"; // $0.005

const app = express();
app.set("trust proxy", true);
app.use(express.json({ limit: "256kb" }));

// Mainnet settlement via PayAI's public facilitator (no keys).
// timeoutMs 10000 bounds the cold-start /supported stall (AGENTS.md).
const facilitatorClient = new HTTPFacilitatorClient({ url: "https://facilitator.payai.network", timeoutMs: 10000 });
const resourceServer = new x402ResourceServer(facilitatorClient).register(
  "eip155:8453",
  new ExactEvmScheme(),
);
app.use(
  paymentMiddleware(
    {
      "POST /api/base-chain-read": {
        accepts: [{ scheme: "exact", price: "$0.002", network: "eip155:8453", payTo: PAYOUT_WALLET, extra: { name: "USD Coin", version: "2" } }],
        description: "Base Chain Read — block number, gas price, ETH + USDC balances for an address, and optional tx lookup, in one call. Live from public Base RPC with fallback; no API key.",
        extensions: declareDiscoveryExtension({
          input: { address: DEFAULT_ADDRESS },
          inputSchema: {
            properties: {
              address: { type: "string", description: "Base address (0x + 40 hex) for ETH + USDC balances. Default: USDC contract." },
              tx_hash: { type: "string", description: "Optional transaction hash (0x + 64 hex) to look up with receipt status." },
            },
          },
          bodyType: "json",
          output: { example: { block_number: 69700000, gas_price_gwei: 0.006, eth_balance: 0, usdc_balance: 0 } },
        }),
      },
      "POST /api/base-token-verdict": {
        accepts: [{ scheme: "exact", price: "$0.01", network: "eip155:8453", payTo: PAYOUT_WALLET, extra: { name: "USD Coin", version: "2" } }],
        description: "Base Token Verdict — one-call risk verdict for a Base token: verified source (Sourcify), DEX liquidity (DexScreener), mint/pause probes, holder concentration, LP lock and transfer probe, itemised into a 0-100 score. Keyless public data.",
        extensions: declareDiscoveryExtension({
          input: { token: "BRETT" },
          inputSchema: {
            properties: {
              token: { type: "string", description: "Base token contract address (0x...) or well-known symbol: USDC, WETH, AERO, DEGEN, BRETT (default BRETT)." },
            },
          },
          bodyType: "json",
          output: { example: { verdict: "LOW RISK", score: 90 } },
        }),
      },
      "POST /api/x402-seller-check": {
        accepts: [{ scheme: "exact", price: "$0.005", network: "eip155:8453", payTo: PAYOUT_WALLET, extra: { name: "USD Coin", version: "2" } }],
        description: "x402 Seller Check — search the public CDP Bazaar discovery index for a domain, service or keyword; returns matching sellers, their per-call prices, networks and pay-to addresses with a min/median/max price summary.",
        extensions: declareDiscoveryExtension({
          input: { query: DEFAULT_QUERY },
          inputSchema: {
            properties: {
              query: { type: "string", description: "Domain, service name or keyword to search in the Bazaar index (default 'token price')." },
            },
          },
          bodyType: "json",
          output: { example: { matches_found: 10, price_summary_usd: { min: 0.001, median: 0.005, max: 0.05 } } },
        }),
      },
    },
    resourceServer,
  ),
);

// Unpaid GET discovery 402s (middleware only 402s the POST verb).
function get402(res, { name, price, amount, route, body, exampleBody }) {
  const payload = {
    x402Version: 2,
    error: `Payment Required — ${name} costs ${price} per call (USDC on Base mainnet, via x402). Use POST.`,
    accepts: [{ scheme: "exact", network: "eip155:8453", amount, asset: USDC_BASE, payTo: PAYOUT_WALLET, extra: { name: "USD Coin", version: "2" }, description: `${name} — ${price} per call, Base mainnet USDC` }],
    method: `POST ${route}`,
    body,
    example_request: { method: "POST", url: `${ORIGIN}${route}`, headers: { "Content-Type": "application/json" }, body: exampleBody },
    example_curl: `curl -X POST ${ORIGIN}${route} -H 'Content-Type: application/json' -d '${JSON.stringify(exampleBody)}'`,
  };
  res.set("Payment-Required", Buffer.from(JSON.stringify(payload)).toString("base64"));
  res.status(402).json(payload);
}

app.get("/api/base-chain-read", (_req, res) =>
  get402(res, {
    name: "Base Chain Read", price: "$0.002", amount: CHAIN_READ_AMOUNT, route: "/api/base-chain-read",
    body: { address: "Base address for ETH + USDC balances (default USDC contract)", tx_hash: "optional tx hash to look up" },
    exampleBody: { address: DEFAULT_ADDRESS },
  }));

app.get("/api/base-token-verdict", (_req, res) =>
  get402(res, {
    name: "Base Token Verdict", price: "$0.01", amount: VERDICT_AMOUNT, route: "/api/base-token-verdict",
    body: { token: "Base token contract address or symbol USDC/WETH/AERO/DEGEN/BRETT (default BRETT)" },
    exampleBody: { token: "BRETT" },
  }));

app.get("/api/x402-seller-check", (_req, res) =>
  get402(res, {
    name: "x402 Seller Check", price: "$0.005", amount: SELLER_CHECK_AMOUNT, route: "/api/x402-seller-check",
    body: { query: "domain, service name or keyword to search in the Bazaar index" },
    exampleBody: { query: DEFAULT_QUERY },
  }));

// Paid handlers — paymentMiddleware 402s unpaid POSTs first.
app.post("/api/base-chain-read", async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const inputSource = body.address === undefined && body.tx_hash === undefined
    ? "defaults (no input supplied with the paid request — ran on the documented example, USDC contract)"
    : "request";
  try {
    const report = await chainRead(body);
    if (!report.ok) return res.status(400).json({ error: report.error });
    res.json({ ...report, input_source: inputSource, price_usd: 0.002 });
  } catch (e) {
    res.status(502).json({ error: `Chain read failed: ${e && e.message ? e.message : e}` });
  }
});

app.post("/api/base-token-verdict", async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  let token = body.token;
  let inputSource = "request";
  if (token === undefined) {
    token = VERDICT_DEFAULT_TOKEN;
    inputSource = "defaults (no token supplied with the paid request — ran on the documented example, BRETT)";
  } else if (typeof token !== "string" || !token.trim()) {
    return res.status(400).json({ error: "token must be a Base contract address (0x...) or a well-known symbol (USDC, WETH, AERO, DEGEN, BRETT)" });
  }
  try {
    const report = await tokenVerdict(token);
    if (!report.ok) return res.status(400).json({ error: report.error });
    res.json({ ...report, input_source: inputSource, price_usd: 0.01 });
  } catch (e) {
    res.status(502).json({ error: `Token verdict failed: ${e && e.message ? e.message : e}` });
  }
});

app.post("/api/x402-seller-check", async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const inputSource = body.query === undefined
    ? "defaults (no query supplied with the paid request — ran on the documented example, 'token price')"
    : "request";
  try {
    const report = await sellerCheck(body.query);
    if (!report.ok) return res.status(502).json({ error: report.error });
    res.json({ ...report, input_source: inputSource, price_usd: 0.005 });
  } catch (e) {
    res.status(502).json({ error: `Seller check failed: ${e && e.message ? e.message : e}` });
  }
});

export default app;

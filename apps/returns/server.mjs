// BenjiWorks Holiday Return Deadline Check — service #23.
// POST /api/holiday-return-deadline, $0.01 per call, x402 on Base mainnet.
// One call returns, per retailer, the extended holiday return deadline
// for gifts bought in the 2026 holiday window, the standard return
// window, and the category exceptions that carry a different date.
// Live-scraped where the retailer's page allows it (Apple, Walmart,
// Target); labelled fallback where the page blocks or is unreachable
// (Amazon, Best Buy); Nike publishes no US holiday extension, so the
// service says so instead of inventing a date. No outcome is promised.
// No private keys. Payout address is public only.
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { checkHolidayReturnDeadline, RETURN_PRICE_USD, DEFAULT_RETAILERS } from "./returnDeadline.mjs";

const PAYOUT_WALLET = "0xE4BC17f7F9537dd5933Bf33Ed52802D89130fE9c";
const PRICE_AMOUNT = "10000"; // $0.01 in USDC atomic units (6 decimals)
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
// syncFacilitatorOnStart=false: buildPaymentRequirements throws when the
// supported-kinds map is empty, so skipping init would turn every
// matched POST (paid and unpaid) into a 500.
const facilitatorClient = new HTTPFacilitatorClient({ url: "https://facilitator.payai.network", timeoutMs: 10000 });
const resourceServer = new x402ResourceServer(facilitatorClient).register(
  "eip155:8453",
  new ExactEvmScheme(),
);
app.use(
  paymentMiddleware(
    {
      "POST /api/holiday-return-deadline": {
        accepts: [{ scheme: "exact", price: "$0.01", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Holiday Return Deadline Check — the extended holiday return deadline per retailer for gifts bought in the 2026 holiday window: Apple, Walmart and Target live-scraped from the retailer's own pages; Amazon and Best Buy from their published 2026 policies, labelled fallback (Amazon blocks automated access, Best Buy's pages are unreachable); Nike publishes no US holiday extension, so the service says so. No deadline is ever invented.",
        extensions: declareDiscoveryExtension({
          input: { retailers: DEFAULT_RETAILERS },
          inputSchema: {
            properties: {
              retailers: { type: "array", items: { type: "string" }, description: "Subset of [amazon, walmart, target, bestbuy, apple, nike]. Default is the default retailer set." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              summary: { earliest_deadline: { retailer: "apple", date: "2027-01-08", days_left: 33 } },
            },
          },
        }),
      },
    },
    resourceServer,
  ),
);

app.get("/health", (_req, res) => res.json({ ok: true, service: "benjiworks-returns", version: "1.0.0" }));

app.get("/", (_req, res) => {
  res.type("text/html").send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BenjiWorks — Holiday Return Deadline Check</title>
<meta name="description" content="The extended holiday return deadline per retailer for gifts bought in the 2026 holiday window. $0.01 per API call, USDC on Base via x402.">
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:820px;margin:0 auto;padding:32px 20px;color:#1a1a1a;line-height:1.55}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px;margin-top:36px}.lede{font-size:18px;color:#333}
code,pre{background:#f0f0f0;border-radius:4px}code{padding:1px 5px}pre{padding:12px;overflow:auto;font-size:13px}
.muted{color:#666;font-size:14px}ul{padding-left:22px}
</style>
</head>
<body>
<h1>BenjiWorks — Holiday Return Deadline Check</h1>
<p class="lede">The extended holiday return deadline per retailer for gifts bought in the 2026 holiday window — Amazon, Walmart, Target, Best Buy, Apple and Nike — with the standard return window and the category exceptions that carry a different date.</p>
<p>Apple, Walmart and Target are read live from each retailer's own published page at call time. Amazon blocks automated access and Best Buy's pages are unreachable, so their dates come from the retailers' own published 2026 policies as corroborated by independent reads, labelled as fallback. Nike publishes no US holiday extension, so the service says so instead of inventing a date. No deadline is ever invented: where a retailer publishes none, the response says so.</p>
<h2>Use it as an API — $0.01 per call</h2>
<pre>curl -X POST ${ORIGIN}/api/holiday-return-deadline \\
  -H 'Content-Type: application/json' \\
  -d '{"retailers": ["amazon", "walmart", "target", "bestbuy", "apple", "nike"]}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { checked_at, retailers, summary }</pre>
<p>Payment goes to Base USDC <code>${PAYOUT_WALLET}</code>. Machine-readable payment details: <a href="/.well-known/x402.json">/.well-known/x402.json</a> · <a href="/openapi.json">/openapi.json</a> · <a href="/health">/health</a></p>
<p class="muted">Questions: korvaelszn@gmail.com. BenjiWorks — Holiday Return Deadline Check, v1.0.0.</p>
</body>
</html>`);
});

// brick.blue domain proof (claim): ownership record the hub checks
// before a listing can be claimed. See brick-blue-hub skill.
app.get("/.well-known/brick-blue.json", (_req, res) => res.json({ key: "Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y", owner: "key:Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y" }));

app.get("/.well-known/x402.json", (_req, res) => res.json({
  x402Version: 2,
  resources: [{
    url: `${ORIGIN}/api/holiday-return-deadline`,
    description: "Holiday Return Deadline Check — the extended holiday return deadline per retailer for gifts bought in the 2026 holiday window, plus the standard return window and category exceptions. Apple, Walmart and Target live-scraped; Amazon and Best Buy labelled fallback; Nike publishes no US holiday extension.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }],
}));

app.get("/openapi.json", (_req, res) => res.json({
  openapi: "3.1.0",
  info: {
    title: "BenjiWorks — Holiday Return Deadline Check",
    version: "1.0.0",
    description: "One paid service in USDC on Base mainnet via x402: the extended holiday return deadline per retailer for gifts bought in the 2026 holiday window. $0.01 per call. Reports what the retailers publish; invents no deadline.",
  },
  servers: [{ url: ORIGIN }],
  paths: {
    "/api/holiday-return-deadline": {
      post: {
        summary: "Holiday Return Deadline Check",
        description: "Extended holiday return deadline per retailer for gifts bought in the 2026 holiday window, plus the standard return window and category exceptions. Price $0.01 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.01",
          description: "Holiday Return Deadline Check — $0.01 per call, Base mainnet USDC",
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
                },
              },
              example: { retailers: DEFAULT_RETAILERS },
            },
          },
        },
        responses: {
          200: { description: "Return-deadline report.", content: { "application/json": { schema: { type: "object", properties: { checked_at: { type: "string" }, retailers: { type: "array", items: { type: "object" } }, summary: { type: "object" } } } } } } ,
          402: { description: "Payment Required — $0.01 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (unknown retailer or empty list)." },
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
  name: "BenjiWorks Holiday Return Deadline Check",
  description: "The extended holiday return deadline per retailer for gifts bought in the 2026 holiday window, plus the standard return window and category exceptions. Apple, Walmart and Target live-scraped; Amazon and Best Buy labelled fallback; Nike publishes no US holiday extension. Live data; invents no deadline.",
  url: "/",
  skills: [{ id: "holiday_return_deadline", description: "Extended holiday return deadline per retailer for gifts bought in the 2026 holiday window, plus the standard return window and category exceptions.", price_usd: RETURN_PRICE_USD }],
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
app.get("/api/holiday-return-deadline", (_req, res) => {
  const body = {
    x402Version: 2,
    error: "Payment Required — Holiday Return Deadline Check costs $0.01 per call (USDC on Base mainnet, via x402). Use POST with { retailers }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Holiday Return Deadline Check — $0.01 per call, Base mainnet USDC" }],
    method: "POST /api/holiday-return-deadline",
    body: { retailers: "Subset of [amazon, walmart, target, bestbuy, apple, nike] (default is the default retailer set)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/holiday-return-deadline`,
      headers: { "Content-Type": "application/json" },
      body: { retailers: DEFAULT_RETAILERS },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/holiday-return-deadline -H 'Content-Type: application/json' -d '{"retailers":["amazon","walmart","target","bestbuy","apple","nike"]}'`,
    // Real result observed 2026-12-06 (local test run against the same
    // engine; dates are live at call time — see RETURNS-NOTES.md).
    // Apple live Jan 8, 2027; Walmart live Jan 31, 2027; Target live
    // Jan 24, 2027 (Apple/Beats/mobile Jan 8); Amazon + Best Buy
    // labelled fallback (Jan 31 / Jan 15); Nike no US holiday extension.
    example_response: {
      checked_at: "2026-12-06T09:41:00.000Z",
      retailers: [
        { retailer: "apple", confidence: "live", holiday_purchase_window: { start: "2026-11-06", end: "2026-12-25" }, holiday_return_deadline: "2027-01-08", standard_window_days: 14, status: "open", days_left: 33 },
        { retailer: "walmart", confidence: "live", holiday_purchase_window: { start: "2026-10-01", end: "2026-12-31" }, holiday_return_deadline: "2027-01-31", standard_window_days: 90, status: "open", days_left: 56 },
        { retailer: "target", confidence: "live", holiday_purchase_window: { start: "2026-11-01", end: "2026-12-24" }, holiday_return_deadline: "2027-01-24", standard_window_days: 90, status: "open", days_left: 49 },
        { retailer: "nike", confidence: "fallback", holiday_return_deadline: null, standard_window_days: 60, note: "Nike publishes no US holiday return extension for 2026 — the standard 60-day window already covers holiday gifts." },
      ],
      summary: { earliest_deadline: { retailer: "apple", date: "2027-01-08", days_left: 33 }, latest_deadline: { retailer: "walmart", date: "2027-01-31", days_left: 56 }, with_deadline: 5, without_deadline: 1, open: 5, passed: 0 },
    },
  };
  // Directory probes (402 Index) read the challenge from the
  // Payment-Required header, not the body — set it, mirroring the
  // middleware's POST 402.
  res.set("Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
  res.status(402).json(body);
});

app.post("/api/holiday-return-deadline", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.01 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the documented defaults and
  // says so via input_source.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  try {
    const report = await checkHolidayReturnDeadline(body);
    if (!report.ok) return res.status(400).json({ error: report.error });
    res.json(report);
  } catch (e) {
    res.status(502).json({ error: `Holiday return deadline check failed: ${e && e.message ? e.message : e}` });
  }
});

export default app;

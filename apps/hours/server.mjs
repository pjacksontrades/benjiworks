// BenjiWorks Holiday Store Hours Check — one paid service, live data.
// POST /api/holiday-store-hours, $0.01 per call, x402 on Base mainnet.
// Is this store open on Christmas Day / New Year's Day, and what are the
// hours? Live-scraped from each retailer's own published holiday-hours
// page where one exists (Walmart, Target, Walgreens, Home Depot);
// labelled fallback for Costco and Best Buy; CVS and Starbucks publish
// no national 2026 schedule, so their entries say so instead of
// inventing hours. No outcome is promised. No private keys. Payout
// address is public only.
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { checkHolidayHours, HOLIDAY_HOURS_PRICE_USD, DEFAULT_RETAILERS, DEFAULT_DATES } from "./holidayHours.mjs";

const PAYOUT_WALLET = "0xE4BC17f7F9537dd5933Bf33Ed52802D89130fE9c";
const PRICE_AMOUNT = "10000"; // $0.01 in USDC atomic units (6 decimals)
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
// ~1s. Do NOT set syncFacilitatorOnStart=false: buildPaymentRequirements
// throws when the supported-kinds map is empty, so skipping init would
// turn every matched POST (paid and unpaid) into a 500.
const facilitatorClient = new HTTPFacilitatorClient({ url: "https://facilitator.payai.network", timeoutMs: 10000 });
const resourceServer = new x402ResourceServer(facilitatorClient).register(
  "eip155:8453",
  new ExactEvmScheme(),
);
app.use(
  paymentMiddleware(
    {
      "POST /api/holiday-store-hours": {
        accepts: [{ scheme: "exact", price: "$0.01", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Holiday Store Hours Check — is this store open on Christmas Day / New Year's Day, and what are the hours? One call returns open/closed + hours for each requested retailer and date, live-scraped from each retailer's own published holiday-hours page where one exists (Walmart, Target, Walgreens, Home Depot); Costco and Best Buy are labelled fallback, and CVS and Starbucks publish no national 2026 schedule, so their entries say so instead of inventing hours.",
        extensions: declareDiscoveryExtension({
          input: { retailers: DEFAULT_RETAILERS, dates: DEFAULT_DATES },
          inputSchema: {
            properties: {
              retailers: { type: "array", items: { type: "string" }, description: "Subset of [walmart, target, bestbuy, costco, cvs, walgreens, starbucks, home-depot]. Default is the default retailer set." },
              dates: { type: "array", items: { type: "string" }, description: "Subset of [2026-12-24, 2026-12-25, 2026-12-31, 2027-01-01]. Default is Christmas Day 2026 and New Year's Day 2027." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              summary: { per_date: [{ date: "2026-12-25", label: "Christmas Day", open: ["Walgreens"], closed: ["Walmart", "Target", "Best Buy", "Costco"], unknown: ["CVS", "Starbucks"] }] },
            },
          },
        }),
      },
    },
    resourceServer,
  ),
);

app.get("/health", (_req, res) => res.json({ ok: true, service: "benjiworks-hours", version: "1.0.0" }));

app.get("/", (_req, res) => {
  res.type("text/html").send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BenjiWorks — Holiday Store Hours Check</title>
<meta name="description" content="Is this store open on Christmas Day / New Year's Day, and what are the hours? One call, every major retailer, live from their published holiday-hours pages. $0.01 per API call, USDC on Base via x402.">
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:820px;margin:0 auto;padding:32px 20px;color:#1a1a1a;line-height:1.55}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px;margin-top:36px}.lede{font-size:18px;color:#333}
code,pre{background:#f0f0f0;border-radius:4px}code{padding:1px 5px}pre{padding:12px;overflow:auto;font-size:13px}
.muted{color:#666;font-size:14px}ul{padding-left:22px}
</style>
</head>
<body>
<h1>BenjiWorks — Holiday Store Hours Check</h1>
<p class="lede">Is this store open on Christmas Day / New Year&rsquo;s Day, and what are the hours? One call returns open/closed plus hours for every major retailer, live from their published holiday-hours pages.</p>
<p>Hours come from each retailer&rsquo;s own published 2026 holiday schedule where one exists (Walmart, Target, Walgreens, Home Depot). Costco and Best Buy entries are labelled fallback (Costco publishes hours per warehouse, not one national page; Best Buy has published no December 2026 store hours). CVS and Starbucks publish no national 2026 schedule, so their entries say so instead of inventing hours. Hours may vary by location — the store locator for your specific store is the final word.</p>
<h2>Use it as an API — $0.01 per call</h2>
<pre>curl -X POST ${ORIGIN}/api/holiday-store-hours \\
  -H 'Content-Type: application/json' \\
  -d '{"retailers": ["walmart", "target", "bestbuy", "costco"], "dates": ["2026-12-25", "2027-01-01"]}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { dates, retailers, summary }</pre>
<p>Payment goes to Base USDC <code>${PAYOUT_WALLET}</code>. Machine-readable payment details: <a href="/.well-known/x402.json">/.well-known/x402.json</a> · <a href="/openapi.json">/openapi.json</a> · <a href="/health">/health</a></p>
<p class="muted">Questions: korvaelszn@gmail.com. BenjiWorks — Holiday Store Hours Check, v1.0.0.</p>
</body>
</html>`);
});

// brick.blue domain proof (claim): ownership record the hub checks
// before a listing can be claimed. See brick-blue-hub skill.
app.get("/.well-known/brick-blue.json", (_req, res) => res.json({ key: "Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y", owner: "key:Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y" }));

app.get("/.well-known/x402.json", (_req, res) => res.json({
  x402Version: 2,
  resources: [{
    url: `${ORIGIN}/api/holiday-store-hours`,
    description: "Holiday Store Hours Check — is this store open on Christmas Day / New Year's Day, and what are the hours? Open/closed plus hours for each requested retailer and date, live-scraped from each retailer's own published holiday-hours page where one exists; Costco and Best Buy are labelled fallback, CVS and Starbucks publish no national 2026 schedule.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }],
}));

app.get("/openapi.json", (_req, res) => res.json({
  openapi: "3.1.0",
  info: {
    title: "BenjiWorks — Holiday Store Hours Check",
    version: "1.0.0",
    description: "One paid service in USDC on Base mainnet via x402: open/closed plus hours for each requested retailer and date, live-scraped from each retailer's own published holiday-hours page where one exists. $0.01 per call. Reports only what the retailers publish; promises no hours a store has not published.",
  },
  servers: [{ url: ORIGIN }],
  paths: {
    "/api/holiday-store-hours": {
      post: {
        summary: "Holiday Store Hours Check",
        description: "Is this store open on Christmas Day / New Year's Day, and what are the hours? Open/closed plus hours for each requested retailer and date. Price $0.01 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.01",
          description: "Holiday Store Hours Check — $0.01 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  retailers: { type: "array", items: { type: "string" }, description: "Subset of [walmart, target, bestbuy, costco, cvs, walgreens, starbucks, home-depot]. Default is the default retailer set." },
                  dates: { type: "array", items: { type: "string" }, description: "Subset of [2026-12-24, 2026-12-25, 2026-12-31, 2027-01-01]. Default is Christmas Day 2026 and New Year's Day 2027." },
                },
              },
              example: { retailers: DEFAULT_RETAILERS, dates: DEFAULT_DATES },
            },
          },
        },
        responses: {
          200: { description: "Store-hours report.", content: { "application/json": { schema: { type: "object", properties: { dates: { type: "array", items: { type: "string" } }, retailers: { type: "array", items: { type: "object" } }, summary: { type: "object" } } } } } } ,
          402: { description: "Payment Required — $0.01 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (unknown retailer or date)." },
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
  name: "BenjiWorks Holiday Store Hours Check",
  description: "Is this store open on Christmas Day / New Year's Day, and what are the hours? Open/closed plus hours for each requested retailer and date, live-scraped from each retailer's own published holiday-hours page where one exists (Walmart, Target, Walgreens, Home Depot); Costco and Best Buy are labelled fallback; CVS and Starbucks publish no national 2026 schedule. Live data; reports only what the retailers publish.",
  url: "/",
  skills: [{ id: "holiday_store_hours", description: "Open/closed plus hours for each requested retailer and date, live-scraped from each retailer's own published holiday-hours page where one exists; labelled fallback for Costco and Best Buy; CVS and Starbucks publish no national 2026 schedule.", price_usd: HOLIDAY_HOURS_PRICE_USD }],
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
app.get("/api/holiday-store-hours", (_req, res) => {
  const body = {
    x402Version: 2,
    error: "Payment Required — Holiday Store Hours Check costs $0.01 per call (USDC on Base mainnet, via x402). Use POST with { retailers, dates }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Holiday Store Hours Check — $0.01 per call, Base mainnet USDC" }],
    method: "POST /api/holiday-store-hours",
    body: { retailers: "Subset of [walmart, target, bestbuy, costco, cvs, walgreens, starbucks, home-depot] (default is the default retailer set)", dates: "Subset of [2026-12-24, 2026-12-25, 2026-12-31, 2027-01-01] (default is Christmas Day 2026 and New Year's Day 2027)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/holiday-store-hours`,
      headers: { "Content-Type": "application/json" },
      body: { retailers: DEFAULT_RETAILERS, dates: DEFAULT_DATES },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/holiday-store-hours -H 'Content-Type: application/json' -d '{"retailers":["walmart","target","bestbuy","costco"],"dates":["2026-12-25","2027-01-01"]}'`,
    // Real result observed 2026-12-06 (local test run against the same
    // engine; hours are live at call time — see HOURS-NOTES.md).
    // Christmas Day: Walmart, Target, Best Buy and Costco closed;
    // Walgreens open regular hours. New Year's Day: Walmart, Target and
    // Best Buy open; Costco closed.
    example_response: {
      dates: DEFAULT_DATES,
      retailers: [
        { retailer: "walmart", confidence: "live", hours: [{ date: "2026-12-25", label: "Christmas Day", open: false, hours: null }, { date: "2027-01-01", label: "New Year's Day", open: true, hours: "Regular hours" }] },
        { retailer: "target", confidence: "live", hours: [{ date: "2026-12-25", label: "Christmas Day", open: false, hours: null }, { date: "2027-01-01", label: "New Year's Day", open: true, hours: null, note: "Store hours vary by location — check the store locator." }] },
        { retailer: "bestbuy", confidence: "fallback", as_of: "2026-12-06", hours: [{ date: "2026-12-25", label: "Christmas Day", open: false, hours: null }, { date: "2027-01-01", label: "New Year's Day", open: true, hours: "10:00 AM – 8:00 PM" }] },
        { retailer: "costco", confidence: "fallback", as_of: "2026-12-06", hours: [{ date: "2026-12-25", label: "Christmas Day", open: false, hours: null }, { date: "2027-01-01", label: "New Year's Day", open: false, hours: null }] },
      ],
      summary: { per_date: [{ date: "2026-12-25", label: "Christmas Day", open: [], closed: ["Walmart", "Target", "Best Buy", "Costco"], unknown: [] }, { date: "2027-01-01", label: "New Year's Day", open: ["Walmart", "Target", "Best Buy"], closed: ["Costco"], unknown: [] }] },
    },
  };
  // Directory probes (402 Index) read the challenge from the
  // Payment-Required header, not the body — set it, mirroring the
  // middleware's POST 402.
  res.set("Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
  res.status(402).json(body);
});

app.post("/api/holiday-store-hours", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.01 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the documented defaults and
  // says so via input_source.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  try {
    const report = await checkHolidayHours(body);
    if (!report.ok) return res.status(400).json({ error: report.error });
    res.json(report);
  } catch (e) {
    res.status(502).json({ error: `Holiday store hours check failed: ${e && e.message ? e.message : e}` });
  }
});

export default app;

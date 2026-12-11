// BenjiWorks x402 Price Finder — one paid meta-service, live data.
// POST /api/x402-price-finder, $0.005 per call, x402 on Base mainnet.
// Searches the public x402 directories for listings matching a task and
// ranks them HONESTLY by price ascending. Our own services appear only
// where they genuinely rank by price — the directories already list
// them, so no special-casing is needed or wanted. Never invents a
// listing or a price. No outcome is promised. No private keys. Payout
// address is public only.
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { findCheapest, parsePriceFinderInput, PRICE_USD, DEFAULT_TASK } from "./priceFinder.mjs";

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
      "POST /api/x402-price-finder": {
        accepts: [{ scheme: "exact", price: "$0.005", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "x402 Price Finder — search the public x402 directories (HIVE402, x402dash, Agent402, agent-tools) for listings matching a task and get them ranked honestly by price ascending, cheapest first. Our own services appear only where they genuinely rank by price; nothing is invented. $0.005 per call.",
        extensions: declareDiscoveryExtension({
          input: { task: DEFAULT_TASK, max_results: 5 },
          inputSchema: {
            properties: {
              task: { type: "string", description: "What you need done, e.g. 'email validation', 'csv validation', 'holiday deals', 'christmas delivery', 'wallet portfolio'. Max 200 chars. Default is 'email validation'." },
              max_results: { type: "integer", description: "How many cheapest matches to return, 1-10. Default is 5." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              results: [{ name: "Email Validate", url: "https://agent402.tools/api/email-validate", price_usd: 0.001 }],
            },
          },
        }),
      },
    },
    resourceServer,
  ),
);

app.get("/health", (_req, res) => res.json({ ok: true, service: "benjiworks-price-finder", version: "1.0.0" }));

app.get("/", (_req, res) => {
  res.type("text/html").send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BenjiWorks — x402 Price Finder</title>
<meta name="description" content="Search the public x402 directories for the cheapest paid API for a task, ranked honestly by price ascending. $0.005 per API call, USDC on Base via x402.">
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:820px;margin:0 auto;padding:32px 20px;color:#1a1a1a;line-height:1.55}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px;margin-top:36px}.lede{font-size:18px;color:#333}
code,pre{background:#f0f0f0;border-radius:4px}code{padding:1px 5px}pre{padding:12px;overflow:auto;font-size:13px}
.muted{color:#666;font-size:14px}ul{padding-left:22px}
</style>
</head>
<body>
<h1>BenjiWorks — x402 Price Finder</h1>
<p class="lede">The cheapest paid API for a task, ranked honestly by price — in one call, from the public x402 directories.</p>
<p>Before an agent pays for an API call, it should know what the call costs everywhere. This searches HIVE402, x402dash, Agent402, and agent-tools for listings matching the task, normalizes their prices, and returns the cheapest first. Our own BenjiWorks services appear only where they genuinely rank by price — for the seasonal tasks (christmas delivery, holiday deals, crypto year end, return deadline, store hours) they are the only listings in HIVE402, so they rank first; for email or CSV validation they rank far below the $0.001 floor, and the results say so. Nothing is invented: a listing with no known price is reported unpriced, and a task with no matches returns an empty list.</p>
<h2>What you get per call</h2>
<ul>
<li><strong>Ranked results</strong> — name, URL, price in USD, payTo wallet where published, source directory, verified/payable flags where published.</li>
<li><strong>Honest ranking</strong> — price ascending across all directories searched. Duplicates (same URL in several directories) are merged, keeping the lowest price.</li>
<li><strong>Auditable sources</strong> — per-source status (ok / timeout / error) and counts, plus an <code>excluded_sources</code> note explaining why x402scan, 402 Index, and the CDP/Circle discovery APIs are not queried.</li>
</ul>
<h2>Use it as an API — $0.005 per call</h2>
<pre>curl -X POST ${ORIGIN}/api/x402-price-finder \\
  -H 'Content-Type: application/json' \\
  -d '{"task": "email validation", "max_results": 5}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { results, unpriced, counts, sources }</pre>
<p>Payment goes to Base USDC <code>${PAYOUT_WALLET}</code>. Machine-readable payment details: <a href="/.well-known/x402.json">/.well-known/x402.json</a> · <a href="/openapi.json">/openapi.json</a> · <a href="/health">/health</a></p>
<p class="muted">Questions: korvaelszn@gmail.com. BenjiWorks — x402 Price Finder, v1.0.0.</p>
</body>
</html>`);
});

// brick.blue domain proof (claim): ownership record the hub checks
// before a listing can be claimed. See brick-blue-hub skill.
app.get("/.well-known/brick-blue.json", (_req, res) => res.json({ key: "Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y", owner: "key:Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y" }));

app.get("/.well-known/x402.json", (_req, res) => res.json({
  x402Version: 2,
  resources: [{
    url: `${ORIGIN}/api/x402-price-finder`,
    description: "x402 Price Finder — search the public x402 directories for listings matching a task, ranked honestly by price ascending, cheapest first. $0.005 per call.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }],
}));

app.get("/openapi.json", (_req, res) => res.json({
  openapi: "3.1.0",
  info: {
    title: "BenjiWorks — x402 Price Finder",
    version: "1.0.0",
    description: "One paid service in USDC on Base mainnet via x402: search the public x402 directories for the cheapest paid API for a task, ranked honestly by price ascending. $0.005 per call. Reports only what the directories return; invents nothing.",
  },
  servers: [{ url: ORIGIN }],
  paths: {
    "/api/x402-price-finder": {
      post: {
        summary: "x402 Price Finder",
        description: "Search the public x402 directories (HIVE402, x402dash, Agent402, agent-tools) for listings matching a task, ranked honestly by price ascending. Price $0.005 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.005",
          description: "x402 Price Finder — $0.005 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  task: { type: "string", description: "What you need done, e.g. 'email validation'. Max 200 chars. Default is 'email validation'." },
                  max_results: { type: "integer", description: "How many cheapest matches to return, 1-10. Default is 5." },
                },
              },
              example: { task: DEFAULT_TASK, max_results: 5 },
            },
          },
        },
        responses: {
          200: { description: "Ranked price results.", content: { "application/json": { schema: { type: "object", properties: { results: { type: "array", items: { type: "object" } }, unpriced: { type: "array", items: { type: "object" } }, counts: { type: "object" }, sources: { type: "object" } } } } } } ,
          402: { description: "Payment Required — $0.005 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (task not a non-empty string <= 200 chars, or max_results outside 1-10)." },
          502: { description: "All directory sources failed — no data to rank. Retry later; nothing was invented." },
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
  name: "BenjiWorks x402 Price Finder",
  description: "Search the public x402 directories for the cheapest paid API for a task, ranked honestly by price ascending. Reports only what the directories return.",
  url: "/",
  skills: [{ id: "x402_price_finder", description: "Find the cheapest paid x402 API for a task, ranked honestly by price ascending across HIVE402, x402dash, Agent402, and agent-tools.", price_usd: PRICE_USD }],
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
app.get("/api/x402-price-finder", (_req, res) => {
  const body = {
    x402Version: 2,
    error: "Payment Required — x402 Price Finder costs $0.005 per call (USDC on Base mainnet, via x402). Use POST with { task, max_results? }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "x402 Price Finder — $0.005 per call, Base mainnet USDC" }],
    method: "POST /api/x402-price-finder",
    body: { task: "what you need done, e.g. 'email validation' (max 200 chars)", max_results: "1-10, default 5" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/x402-price-finder`,
      headers: { "Content-Type": "application/json" },
      body: { task: DEFAULT_TASK, max_results: 5 },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/x402-price-finder -H 'Content-Type: application/json' -d '{"task":"email validation","max_results":5}'`,
    // Real result observed 2026-12-06 (local test run against the same
    // engine; prices are live at call time — see local-test/test-price-finder.mjs).
    // "email validation": cheapest $0.001 (Email Validate, agent402.tools),
    // then $0.001 Email Guard, then agent-tools email services at $0.001.
    // Our Email Hygiene ($0.05) ranks far below the top 5 — honest rank.
    example_response: {
      task: "email validation",
      results: [
        { name: "Email Validate", url: "https://agent402.tools/api/email-validate", price_usd: 0.001, payTo: null, source: "agent402" },
        { name: "Email Guard", url: "https://agent402.tools/api/email-guard", price_usd: 0.001, payTo: null, source: "agent402" },
      ],
      counts: { matched: 25, priced: 23, unpriced: 2 },
    },
  };
  res.set("Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
  res.status(402).json(body);
});

app.post("/api/x402-price-finder", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.005 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the documented default task
  // ("email validation") and says so via input_source.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const parsed = parsePriceFinderInput(body && Object.keys(body).length === 0 ? undefined : body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  try {
    const report = await findCheapest(parsed.task, parsed.max_results);
    if (!report.ok) return res.status(502).json({ error: "All directory sources failed — no data to rank. Retry later; nothing was invented.", sources: report.sources });
    res.json({ ...report, input_source: parsed.input_source });
  } catch (e) {
    res.status(502).json({ error: `Price finder failed: ${e && e.message ? e.message : e}` });
  }
});

export default app;

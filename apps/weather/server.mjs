// BenjiWorks Holiday Travel Weather + Holiday Storm Alerts — two paid
// services, live data from the US National Weather Service
// (api.weather.gov, keyless, no daily cap) + Open-Meteo geocoding
// (keyless). US-ONLY: NWS covers the United States; non-US places return
// verdict "unsupported". The NWS forecast covers 7 days ahead: a date
// beyond the window returns verdict "out_of_range" with the latest
// forecastable date — never a made-up forecast. $0.01 per call each,
// x402 on Base mainnet. No outcome is promised. No API keys.
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { checkTravelWeather, checkStormAlerts, TRAVEL_PRICE_USD, ALERTS_PRICE_USD, DEFAULT_DATE, DEFAULT_PLACES, DISRUPTION_THRESHOLDS } from "./weather.mjs";

const PAYOUT_WALLET = "0xE4BC17f7F9537dd5933Bf33Ed52802D89130fE9c";
const TRAVEL_PRICE_AMOUNT = "10000"; // $0.01 in USDC atomic units (6 decimals)
const ALERTS_PRICE_AMOUNT = "10000"; // $0.01 in USDC atomic units (6 decimals)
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
      "POST /api/holiday-travel-weather": {
        accepts: [{ scheme: "exact", price: "$0.01", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Holiday Travel Weather Forecast Check — will snow, ice, or wind disrupt a Christmas trip? Per-place NWS forecast (temperature, snowfall, precipitation chance, wind gusts) with a stated disruption-risk verdict (low/medium/high) and the worst leg. US-only; NWS forecasts 7 days ahead, so dates beyond the window return out_of_range with the latest forecastable date.",
        extensions: declareDiscoveryExtension({
          input: { places: DEFAULT_PLACES, date: DEFAULT_DATE },
          inputSchema: {
            properties: {
              places: { type: "array", items: { type: "object" }, description: "1-4 places, each {name} or {name, lat, lon}. Default is New York, Chicago, Denver." },
              date: { type: "string", description: "Travel date YYYY-MM-DD. Default 2026-12-24. NWS forecasts 7 days ahead — dates beyond the window return out_of_range." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              date: "2026-12-10",
              places: [{ name: "Miami", temp_c: 28.9, snowfall_mm: 0, disruption_risk: "low" }],
            },
          },
        }),
      },
      "POST /api/holiday-storm-alerts": {
        accepts: [{ scheme: "exact", price: "$0.01", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Holiday Storm Alerts — the active National Weather Service alerts for each place on a trip: winter storm warnings, watches, advisories, and flood statements, with severity, headline, effective/expires times, and area. US-only.",
        extensions: declareDiscoveryExtension({
          input: { places: DEFAULT_PLACES },
          inputSchema: {
            properties: {
              places: { type: "array", items: { type: "object" }, description: "1-4 places, each {name} or {name, lat, lon}. Default is New York, Chicago, Denver." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              summary: { places_checked: 3, places_with_alerts: 2, total_active_alerts: 2 },
            },
          },
        }),
      },
    },
    resourceServer,
  ),
);

app.get("/health", (_req, res) => res.json({ ok: true, service: "benjiworks-weather", version: "1.1.0" }));

app.get("/", (_req, res) => {
  res.type("text/html").send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BenjiWorks — Holiday Travel Weather + Storm Alerts</title>
<meta name="description" content="Will snow, ice, or wind disrupt a Christmas trip? Live NWS forecasts and active storm alerts per place, $0.01 per API call, USDC on Base via x402.">
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:820px;margin:0 auto;padding:32px 20px;color:#1a1a1a;line-height:1.55}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px;margin-top:36px}.lede{font-size:18px;color:#333}
code,pre{background:#f0f0f0;border-radius:4px}code{padding:1px 5px}pre{padding:12px;overflow:auto;font-size:13px}
.muted{color:#666;font-size:14px}ul{padding-left:22px}
</style>
</head>
<body>
<h1>BenjiWorks — Holiday Travel Weather + Storm Alerts</h1>
<p class="lede">Will snow, ice, or wind disrupt a Christmas trip? Live forecasts and active National Weather Service alerts for each place on the route, with a stated disruption-risk verdict per place and the worst leg named.</p>
<p>Live data from api.weather.gov (keyless, no daily cap) with place names resolved by Open-Meteo geocoding. US-only: NWS covers the United States, and non-US places return verdict "unsupported" and say so. The NWS forecast covers 7 days ahead — a date beyond the window returns verdict "out_of_range" with the latest forecastable date, never a made-up forecast. It reports what the NWS shows and nothing else: it does not promise a trip will or will not be disrupted.</p>
<h2>Holiday Travel Weather Forecast Check — $0.01 per call</h2>
<p>Per place: temperature, snowfall (mm), precipitation chance, wind gusts, the forecast in words, and a disruption-risk verdict (low / medium / high) against stated thresholds — high at 10mm+ snow, 60+ kph gusts, or 70%+ precipitation chance with snow/ice in the forecast; medium at any snow, 50%+ precipitation chance, or 40+ kph gusts.</p>
<pre>curl -X POST ${ORIGIN}/api/holiday-travel-weather \\
  -H 'Content-Type: application/json' \\
  -d '{"places": [{"name": "New York"}, {"name": "Chicago"}, {"name": "Denver"}], "date": "2026-12-12"}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { date, places, worst_leg, counts }</pre>
<h2>Holiday Storm Alerts — $0.01 per call</h2>
<p>The active NWS alerts for each place: winter storm warnings, watches, advisories, flood statements — event, severity, headline, effective/expires times, area, and a short description. Severe alerts (Extreme/Severe) are flagged per place and in the summary.</p>
<pre>curl -X POST ${ORIGIN}/api/holiday-storm-alerts \\
  -H 'Content-Type: application/json' \\
  -d '{"places": [{"name": "New York"}, {"name": "Chicago"}, {"name": "Denver"}]}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { places, summary }</pre>
<p>Payment goes to Base USDC <code>${PAYOUT_WALLET}</code>. Machine-readable payment details: <a href="/.well-known/x402.json">/.well-known/x402.json</a> · <a href="/openapi.json">/openapi.json</a> · <a href="/health">/health</a></p>
<p class="muted">Questions: korvaelszn@gmail.com. BenjiWorks — Holiday Travel Weather Forecast Check + Holiday Storm Alerts, v1.1.0.</p>
</body>
</html>`);
});

// brick.blue domain proof (claim): ownership record the hub checks
// before a listing can be claimed. See brick-blue-hub skill.
app.get("/.well-known/brick-blue.json", (_req, res) => res.json({ key: "Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y", owner: "key:Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y" }));

app.get("/.well-known/x402.json", (_req, res) => res.json({
  x402Version: 2,
  resources: [{
    url: `${ORIGIN}/api/holiday-travel-weather`,
    description: "Holiday Travel Weather Forecast Check — will snow, ice, or wind disrupt a Christmas trip? Per-place NWS forecast with a stated disruption-risk verdict (low/medium/high) and the worst leg. US-only; NWS forecasts 7 days ahead.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: TRAVEL_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }, {
    url: `${ORIGIN}/api/holiday-storm-alerts`,
    description: "Holiday Storm Alerts — the active National Weather Service alerts for each place on a trip: winter storm warnings, watches, advisories, flood statements, with severity, headline, effective/expires times, and area. US-only.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: ALERTS_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }],
}));

app.get("/openapi.json", (_req, res) => res.json({
  openapi: "3.1.0",
  info: {
    title: "BenjiWorks — Holiday Travel Weather Forecast Check + Holiday Storm Alerts",
    version: "1.1.0",
    description: "Two paid services in USDC on Base mainnet via x402: a per-place NWS travel-weather forecast check with a stated disruption-risk verdict, and the active NWS storm alerts per place. US-only; NWS forecasts 7 days ahead. $0.01 per call each. Reports what the NWS shows; promises no trip outcome.",
  },
  servers: [{ url: ORIGIN }],
  paths: {
    "/api/holiday-travel-weather": {
      post: {
        summary: "Holiday Travel Weather Forecast Check",
        description: "Per-place NWS forecast (temperature, snowfall, precipitation chance, wind gusts) with a stated disruption-risk verdict and the worst leg. US-only; dates beyond the 7-day NWS window return out_of_range. Price $0.01 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: TRAVEL_PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.01",
          description: "Holiday Travel Weather Forecast Check — $0.01 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  places: { type: "array", items: { type: "object" }, description: "1-4 places, each {name} or {name, lat, lon}. Default is New York, Chicago, Denver." },
                  date: { type: "string", description: "Travel date YYYY-MM-DD. Default 2026-12-24. NWS forecasts 7 days ahead." },
                },
              },
              example: { places: DEFAULT_PLACES, date: "2026-12-12" },
            },
          },
        },
        responses: {
          200: { description: "Weather report.", content: { "application/json": { schema: { type: "object", properties: { date: { type: "string" }, places: { type: "array", items: { type: "object" } }, worst_leg: { type: "object" }, counts: { type: "object" } } } } } } ,
          402: { description: "Payment Required — $0.01 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (bad places or date)." },
        },
      },
    },
    "/api/holiday-storm-alerts": {
      post: {
        summary: "Holiday Storm Alerts",
        description: "The active NWS alerts for each place: winter storm warnings, watches, advisories, flood statements, with severity, headline, effective/expires times, area, and description. US-only. Price $0.01 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: ALERTS_PRICE_AMOUNT,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price: "$0.01",
          description: "Holiday Storm Alerts — $0.01 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  places: { type: "array", items: { type: "object" }, description: "1-4 places, each {name} or {name, lat, lon}. Default is New York, Chicago, Denver." },
                },
              },
              example: { places: DEFAULT_PLACES },
            },
          },
        },
        responses: {
          200: { description: "Alerts report.", content: { "application/json": { schema: { type: "object", properties: { places: { type: "array", items: { type: "object" } }, summary: { type: "object" } } } } } } ,
          402: { description: "Payment Required — $0.01 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (bad places)." },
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
  name: "BenjiWorks Holiday Travel Weather Forecast Check + Holiday Storm Alerts",
  description: "Will snow, ice, or wind disrupt a Christmas trip? Live NWS forecasts with stated disruption-risk verdicts per place, plus the active NWS storm alerts per place. US-only; NWS forecasts 7 days ahead. Reports only what the NWS shows.",
  url: "/",
  skills: [{ id: "holiday_travel_weather", description: "Per-place NWS travel-weather forecast check: temperature, snowfall, precipitation chance, wind gusts, and a stated disruption-risk verdict (low/medium/high) with the worst leg. US-only; dates beyond the 7-day window return out_of_range.", price_usd: TRAVEL_PRICE_USD },
    { id: "holiday_storm_alerts", description: "The active NWS alerts for each place on a trip: winter storm warnings, watches, advisories, flood statements, with severity, headline, effective/expires times, and area. US-only.", price_usd: ALERTS_PRICE_USD }],
  payout_wallet_base_usdc: PAYOUT_WALLET,
}));

// Directory health probes (x402scan, HIVE402, agent-tools.cloud, 402index)
// check the endpoint with an unpaid GET. A 404 reads as "down"; a 402
// says the paid service is live. The @x402/express middleware only
// matches the configured verb, so a GET on a POST-only route falls
// through to Express's default 404 without this explicit handler.
// The Payment-Required header is set too: 402 Index probes read the
// challenge from the header, not the body (lesson from service #17).
app.get("/api/holiday-travel-weather", (_req, res) => {
  const body = {
    x402Version: 2,
    error: "Payment Required — Holiday Travel Weather Forecast Check costs $0.01 per call (USDC on Base mainnet, via x402). Use POST with { places, date }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: TRAVEL_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Holiday Travel Weather Forecast Check — $0.01 per call, Base mainnet USDC" }],
    method: "POST /api/holiday-travel-weather",
    body: { places: "1-4 places, each {name} or {name, lat, lon} (default New York, Chicago, Denver)", date: "Travel date YYYY-MM-DD (default 2026-12-24; NWS forecasts 7 days ahead)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/holiday-travel-weather`,
      headers: { "Content-Type": "application/json" },
      body: { places: DEFAULT_PLACES, date: "2026-12-12" },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/holiday-travel-weather -H 'Content-Type: application/json' -d '{"places":[{"name":"New York"},{"name":"Chicago"},{"name":"Denver"}],"date":"2026-12-12"}'`,
    // Real result observed 2026-12-06 (local test run against the same
    // engine; weather is live at call time — see WEATHER-NOTES.md).
    // Miami Dec 10: 28.9C, 0mm snow, 11% precip, 22.2 kph gusts, Sunny,
    // low risk. Dec 24 requested on Dec 6 returns out_of_range on all
    // three defaults (NWS 7-day window ends Dec 13).
    example_response: {
      date: "2026-12-10",
      places: [
        { name: "Miami", lat: 25.7617, lon: -80.1918, temp_c: 28.9, snowfall_mm: 0, precipitation_probability_pct: 11, wind_kph: 22.2, short_forecast: "Sunny", disruption_risk: "low" },
      ],
      worst_leg: { name: "Miami", disruption_risk: "low" },
    },
  };
  res.set("Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
  res.status(402).json(body);
});

app.post("/api/holiday-travel-weather", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.01 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the documented defaults and
  // says so via input_source.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  try {
    const report = await checkTravelWeather(body);
    if (!report.ok) return res.status(400).json({ error: report.error });
    res.json(report);
  } catch (e) {
    res.status(502).json({ error: `Holiday travel weather check failed: ${e && e.message ? e.message : e}` });
  }
});

// Same GET-402 pattern as /api/holiday-travel-weather.
app.get("/api/holiday-storm-alerts", (_req, res) => {
  const body = {
    x402Version: 2,
    error: "Payment Required — Holiday Storm Alerts costs $0.01 per call (USDC on Base mainnet, via x402). Use POST with { places }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: ALERTS_PRICE_AMOUNT, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Holiday Storm Alerts — $0.01 per call, Base mainnet USDC" }],
    method: "POST /api/holiday-storm-alerts",
    body: { places: "1-4 places, each {name} or {name, lat, lon} (default New York, Chicago, Denver)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/holiday-storm-alerts`,
      headers: { "Content-Type": "application/json" },
      body: { places: DEFAULT_PLACES },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/holiday-storm-alerts -H 'Content-Type: application/json' -d '{"places":[{"name":"New York"},{"name":"Chicago"},{"name":"Denver"}]}'`,
    // Real result observed 2026-12-06 (local test run against the same
    // engine; alerts are live at call time — see WEATHER-NOTES.md).
    // New York: 1 active alert (Coastal Flood Statement, Minor);
    // Chicago: none; Denver: 1 (Winter Weather Advisory, Moderate,
    // 2-6 inches of snow).
    example_response: {
      places: [
        { name: "New York", alerts: [{ event: "Coastal Flood Statement", severity: "Minor", headline: "Coastal Flood Statement issued December 6 at 3:37AM EST until December 7 at 9:00AM EST by NWS Upton NY" }], any_severe: false },
        { name: "Chicago", alerts: [], any_severe: false },
      ],
      summary: { places_checked: 3, places_with_alerts: 2, total_active_alerts: 2, severe_alerts: 0 },
    },
  };
  res.set("Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
  res.status(402).json(body);
});

app.post("/api/holiday-storm-alerts", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.01 settlement.
  // Same fallback contract as the other BenjiWorks services: a paid
  // request with no usable input runs on the documented defaults and
  // says so via input_source.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  try {
    const report = await checkStormAlerts(body);
    if (!report.ok) return res.status(400).json({ error: report.error });
    res.json(report);
  } catch (e) {
    res.status(502).json({ error: `Holiday storm alerts check failed: ${e && e.message ? e.message : e}` });
  }
});

export default app;

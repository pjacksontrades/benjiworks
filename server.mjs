// BenjiWorks consolidated app — migration off Vercel (team fair-use block,
// Dec 11, 2026) to a single free Node host. Holiday guide + all 25 live
// x402 paid routes in one Express process (repriced Dec 12, 2026 into
// the proven $0.002-0.02 band; +3 demand-matched routes). Same paths,
// same payTo, same PayAI facilitator as the Vercel apps; each former app
// is mounted unchanged from ./apps/<name>/server.mjs (origins rewritten
// to BASE_URL). Dead services (gift-price, wallet-history, tax-loss)
// stay dead — not present here.
process.env.VERCEL = "1"; // sub-apps: no self-listen, log to /tmp
import express from "express";

const BASE_URL = process.env.BASE_URL || "https://benjiworks.onrender.com";
const PAYOUT_WALLET = "0xE4BC17f7F9537dd5933Bf33Ed52802D89130fE9c";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

// Route inventory: [path, priceUsd, amountAtomic, description]
const ROUTES = [
  ["/api/csv-preflight", "$0.01", "10000", "CSV Preflight Check — validate a CSV before import: delimiter, header, ragged rows, type conflicts."],
  ["/api/email-hygiene", "$0.003", "3000", "Email Hygiene Check — syntax, disposable/role detection and MX presence per address."],
  ["/api/url-health", "$0.005", "5000", "URL Health Check — status, redirects, TLS and response timing per URL."],
  ["/api/domain-snapshot", "$0.005", "5000", "Domain Snapshot — DNS, TLS, HTTP and registration facts per domain."],
  ["/api/email-auth", "$0.005", "5000", "Email Authentication Check — SPF, DKIM and DMARC posture per domain."],
  ["/api/site-audit", "$0.01", "10000", "Site Audit — combined URL health, domain and email-auth checks per domain."],
  ["/api/convert", "$0.01", "10000", "Convert — data format conversion (CSV/JSON and more)."],
  ["/api/base-new-pairs", "$0.02", "20000", "Base New Pairs — newly created Uniswap pairs on Base."],
  ["/api/base-whale", "$0.02", "20000", "Base Whale Watcher — large transfers for a Base token."],
  ["/api/base-token-price", "$0.002", "2000", "Base Token Price — live USD price for a Base token."],
  ["/api/base-token-risk", "$0.01", "10000", "Base Token Risk — mint/pause probes, liquidity, LP lock, holder concentration."],
  ["/api/render", "$0.01", "10000", "Render — headless Chromium page render to text/HTML."],
  ["/api/batch-render", "$0.02", "20000", "Batch Render — render several URLs in one browser launch."],
  ["/api/screenshot", "$0.01", "10000", "Screenshot — headless Chromium page screenshot."],
  ["/api/base-wallet-portfolio", "$0.01", "10000", "Base Wallet Portfolio — ETH + ERC20 balances priced in USD."],
  ["/api/christmas-delivery", "$0.01", "10000", "Christmas Delivery Cutoff Check — last order dates per retailer."],
  ["/api/holiday-deals", "$0.01", "10000", "Holiday Deals Feed — current holiday deals for a query."],
  ["/api/year-end-market", "$0.005", "5000", "Year-End Market Check — SPY/QQQ/DIA/IWM quotes and Santa-rally read."],
  ["/api/dividend-check", "$0.002", "2000", "Dividend Check — dividend yield, payout and ex-date facts per ticker."],
  ["/api/crypto-year-end", "$0.005", "5000", "Crypto Year-End Check — December/January price read per token."],
  ["/api/holiday-travel-weather", "$0.01", "10000", "Holiday Travel Weather Forecast Check — forecast per place and date."],
  ["/api/holiday-storm-alerts", "$0.01", "10000", "Holiday Storm Alerts — active weather alerts per place."],
  ["/api/holiday-return-deadline", "$0.01", "10000", "Holiday Return Deadline Check — extended holiday return deadline per retailer."],
  ["/api/holiday-store-hours", "$0.01", "10000", "Holiday Store Hours Check — holiday opening hours per retailer and date."],
  ["/api/x402-price-finder", "$0.005", "5000", "x402 Price Finder — search public x402 directories, ranked by price."],
  ["/api/base-chain-read", "$0.002", "2000", "Base Chain Read — block number, gas price, ETH + USDC balances and tx lookup in one call."],
  ["/api/base-token-verdict", "$0.01", "10000", "Base Token Verdict — verified source, DEX liquidity and on-chain risk probes in one 0-100 verdict."],
  ["/api/x402-seller-check", "$0.005", "5000", "x402 Seller Check — search the CDP Bazaar index for sellers and per-call prices."],
];

const app = express();
app.set("trust proxy", true);

// Some legacy GET 402 handlers don't set the Payment-Required header
// that directory probes read. Backfill it from the JSON body.
app.use((req, res, next) => {
  if (req.method === "GET" && req.path.startsWith("/api/")) {
    const origJson = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode === 402 && !res.getHeader("Payment-Required")) {
        try {
          res.set("Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
        } catch {}
      }
      return origJson(body);
    };
  }
  next();
});

app.get("/health", (_req, res) =>
  res.json({ ok: true, service: "benjiworks", version: "2.0.0", routes: ROUTES.length }));

// brick.blue domain proof (same key as the Vercel apps claimed with)
app.get("/.well-known/brick-blue.json", (_req, res) =>
  res.json({ key: "Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y", owner: "key:Gv9K1NCbNmdj9mSkunFPDYVnP1SNhzDvzaY3L6eWaH9Y" }));

app.get("/.well-known/x402.json", (_req, res) =>
  res.json({
    x402Version: 2,
    resources: ROUTES.map(([path, price, amount, description]) => ({
      url: `${BASE_URL}${path}`,
      description: `${description} ${price} per call, USDC on Base mainnet via x402.`,
      accepts: [{ scheme: "exact", network: "eip155:8453", amount, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
    })),
  }));

app.get("/openapi.json", (_req, res) => {
  const paths = {
    "/health": {
      get: {
        summary: "Health check",
        security: [],
        responses: { 200: { description: "Service is up." } },
      },
    },
  };
  for (const [path, price, amount, description] of ROUTES) {
    paths[path] = {
      post: {
        summary: description.split(" — ")[0],
        description: `${description} Price ${price} in USDC on Base mainnet, paid via x402.`,
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount,
          asset: USDC_BASE,
          payTo: PAYOUT_WALLET,
          price,
          description: `${description.split(" — ")[0]} — ${price} per call, Base mainnet USDC`,
          mimeType: "application/json",
        },
        requestBody: { required: false, content: { "application/json": { schema: { type: "object" } } } },
        responses: {
          200: { description: "Paid result." },
          402: { description: `Payment Required — ${price} USDC on Base mainnet via x402.` },
        },
      },
    };
  }
  res.json({
    openapi: "3.1.0",
    info: {
      title: "BenjiWorks — paid API services (x402, Base USDC)",
      version: "2.0.0",
      contact: { name: "BenjiWorks", email: "benjik@muse.ai", url: BASE_URL },
      description: `${ROUTES.length} paid services in USDC on Base mainnet via x402, plus the free BenjiWorks Holiday Guide at /.`,
    },
    servers: [{ url: BASE_URL }],
    paths,
  });
});

app.get("/.well-known/agent-card.json", (_req, res) =>
  res.json({
    name: "BenjiWorks",
    description: `Holiday shopping guides plus ${ROUTES.length} paid API services in USDC on Base via x402: data checks, Base chain data, rendering, holiday delivery/returns/hours/weather and year-end market reads.`,
    url: `${BASE_URL}/`,
    skills: ROUTES.map(([path, price, , description]) => ({
      id: path.replace("/api/", "").replaceAll("-", "_"),
      description,
      price_usd: Number(price.slice(1)),
    })),
    payout_wallet_base_usdc: PAYOUT_WALLET,
  }));

// Mount order: guide first (owns /, guide pages, robots/sitemap/llms;
// its terminal 404 was neutralized in the copy), then the paid apps.
// Each paid app's own /, /health and discovery docs are shadowed by the
// handlers above and the guide; their /api/* routes, /mcp and
// /downloads fall through to them.
const guide = (await import("./apps/holiday-guide/server.mjs")).default;
app.use(guide);
for (const name of ["public", "base-pairs", "demand", "render", "wallet", "yearend",
                    "crypto-yearend", "weather", "returns", "hours", "price-finder"]) {
  const sub = (await import(`./apps/${name}/server.mjs`)).default;
  app.use(sub);
}

app.use((req, res) => {
  if (req.path.startsWith("/api/") || req.path.startsWith("/.well-known/")) {
    return res.status(404).json({ error: "not found", service: "benjiworks" });
  }
  res.status(404).type("text/html").send(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Page not found — BenjiWorks</title></head><body><h1>Page not found</h1><p>Start at the <a href="/">holiday guide index</a>.</p></body></html>`);
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`benjiworks consolidated listening on 0.0.0.0:${PORT} routes=${ROUTES.length} base=${BASE_URL}`);
});

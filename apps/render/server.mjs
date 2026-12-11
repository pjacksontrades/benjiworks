// BenjiWorks Render — JS-rendered web extraction, $0.02 per call.
// POST /api/render renders a URL in a real headless browser and returns
// the rendered text (and a lightweight markdown version). No outcome is
// promised. No private keys. Payout address is public only.
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import {
  renderPage, renderBatch, screenshotPage, validateUrl, EXAMPLE_URL,
  MAX_URL_LEN, MAX_CHARS_DEFAULT, MAX_CHARS_CAP, RENDER_TIMEOUT_MS,
  BATCH_MAX_URLS,
} from "./render.mjs";

const PAYOUT_WALLET = "0xE4BC17f7F9537dd5933Bf33Ed52802D89130fE9c";
const PRICE_USD = 0.02;
const PRICE_UNITS = "20000"; // USDC has 6 decimals: 20000 = $0.02
const BATCH_PRICE_USD = 0.05;
const BATCH_PRICE_UNITS = "50000"; // $0.05
const SCREENSHOT_PRICE_USD = 0.05;
const SCREENSHOT_PRICE_UNITS = "50000"; // $0.05
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const ORIGIN = "https://benjiworks.onrender.com";

const app = express();
app.set("trust proxy", true);
app.use(express.json({ limit: "64kb" }));

// Mainnet settlement via PayAI's public facilitator (no keys).
const facilitatorClient = new HTTPFacilitatorClient({ url: "https://facilitator.payai.network", timeoutMs: 10000 });
const resourceServer = new x402ResourceServer(facilitatorClient).register(
  "eip155:8453",
  new ExactEvmScheme(),
);
app.use(
  paymentMiddleware(
    {
      "POST /api/render": {
        accepts: [{ scheme: "exact", price: "$0.02", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "JS-Rendered Web Extraction — renders a URL in a real headless browser and returns the rendered text and markdown. $0.02 per call, Base mainnet USDC.",
        extensions: declareDiscoveryExtension({
          input: { url: EXAMPLE_URL },
          inputSchema: {
            properties: {
              url: { type: "string", description: "Absolute http(s) URL to render, max 2048 characters. Private/reserved hosts are rejected without fetching." },
              max_chars: { type: "integer", description: "Max characters returned for text and markdown each. Default 20000, cap 100000." },
            },
            required: ["url"],
          },
          bodyType: "json",
          output: {
            example: {
              verdict: "ok",
              url: EXAMPLE_URL,
              url_final: EXAMPLE_URL,
              title: "Example Domain",
              text: "Example Domain\nThis domain is for use in illustrative examples in documents.",
            },
          },
        }),
      },
      "POST /api/batch-render": {
        accepts: [{ scheme: "exact", price: "$0.05", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Batch Render — renders up to 5 URLs in one call in a real headless browser and returns the rendered text per URL. $0.05 per call, Base mainnet USDC.",
        extensions: declareDiscoveryExtension({
          input: { urls: [EXAMPLE_URL, "https://example.org"], max_chars: 20000 },
          inputSchema: {
            properties: {
              urls: { type: "array", items: { type: "string" }, description: "1-5 absolute http(s) URLs to render, each max 2048 characters. Private/reserved hosts are rejected without fetching." },
              max_chars: { type: "integer", description: "Max characters returned for text and markdown per page. Default 20000, cap 100000." },
            },
            required: ["urls"],
          },
          bodyType: "json",
          output: {
            example: {
              counts: { requested: 2, returned: 2, ok: 2, unreachable: 0, invalid_url: 0, timeout: 0 },
              results: [{ verdict: "ok", url: EXAMPLE_URL, url_final: EXAMPLE_URL, title: "Example Domain", text: "Example Domain\nThis domain is for use in illustrative examples in documents." }],
            },
          },
        }),
      },
      "POST /api/screenshot": {
        accepts: [{ scheme: "exact", price: "$0.05", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Screenshot — renders a URL in a real headless browser and returns the page as a PNG image. $0.05 per call, Base mainnet USDC.",
        extensions: declareDiscoveryExtension({
          input: { url: EXAMPLE_URL, width: 1280, height: 800, full_page: false },
          inputSchema: {
            properties: {
              url: { type: "string", description: "Absolute http(s) URL to screenshot, max 2048 characters. Private/reserved hosts are rejected without fetching." },
              width: { type: "integer", description: "Viewport width in pixels. Default 1280, range 320-1920." },
              height: { type: "integer", description: "Viewport height in pixels. Default 800, range 240-1080." },
              full_page: { type: "boolean", description: "Capture the full page height instead of just the viewport. Default false." },
            },
            required: ["url"],
          },
          bodyType: "json",
          output: { example: { verdict: "ok", width: 1280, height: 800, png_bytes: 81437 } },
        }),
      },
    },
    resourceServer,
  ),
);

app.get("/health", (_req, res) => res.json({ ok: true, service: "benjiworks-render", version: "1.1.0" }));

app.get("/", (req, res) => {
  const accept = String(req.headers.accept || "");
  if (req.query.format === "json" || (accept.includes("application/json") && !accept.includes("text/html"))) {
    return res.json({
      service: "BenjiWorks Render — JS-Rendered Web Extraction",
      description: "Renders a URL in a real headless browser and returns the rendered text and markdown. For pages that need JavaScript to show their content. $0.02 per call, USDC on Base mainnet, paid via x402.",
      payout_wallet_base_usdc: PAYOUT_WALLET,
      endpoints: { x402_paid_render: "POST /api/render — $0.02 per call, x402 on Base mainnet", x402_paid_batch_render: "POST /api/batch-render — $0.05 per call, x402 on Base mainnet", x402_paid_screenshot: "POST /api/screenshot — $0.05 per call, x402 on Base mainnet" },
    });
  }
  res.type("text/html").send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BenjiWorks Render — JS-Rendered Web Extraction</title>
<meta name="description" content="Render any public URL in a real headless browser and get the rendered text and markdown back. For pages that need JavaScript to show their content. $0.02 per API call, USDC on Base.">
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:820px;margin:0 auto;padding:32px 20px;color:#1a1a1a;line-height:1.55}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px;margin-top:36px}.lede{font-size:18px;color:#333}
.card{border:1px solid #ddd;border-radius:10px;padding:16px 18px;margin:16px 0;background:#fafafa}
code,pre{background:#f0f0f0;border-radius:4px}code{padding:1px 5px}pre{padding:12px;overflow:auto;font-size:13px}
.muted{color:#666;font-size:14px}ul{padding-left:22px}
</style>
</head>
<body>
<h1>BenjiWorks Render — JS-Rendered Web Extraction</h1>
<p class="lede">Give it a URL. It opens the page in a <strong>real headless browser</strong>, waits for JavaScript to run, and returns the rendered text and markdown.</p>
<p>For pages that show nothing to a plain fetcher — single-page apps, lazy-loaded content, anything that needs JS to appear. Plain static fetches are cheaper elsewhere; this is the render.</p>

<h2>What it returns</h2>
<ul>
<li><strong>title</strong> — the page title.</li>
<li><strong>url_final</strong> — the URL after redirects.</li>
<li><strong>text</strong> — the rendered visible text.</li>
<li><strong>markdown</strong> — headings, paragraphs, lists and links as lightweight markdown.</li>
<li><strong>verdict</strong> — <code>ok</code>, or <code>unreachable</code> when the page could not be loaded (DNS failure, navigation failure).</li>
</ul>
<p class="muted">Limits: one URL per call, max 2,048 characters; rendered text and markdown each capped at 20,000 characters by default (up to 100,000 on request); 30-second render timeout. Non-http(s) URLs and private/reserved hosts are rejected without fetching.</p>

<h2>Two more services on this app</h2>
<ul>
<li><strong>Batch Render — POST /api/batch-render, $0.05/call:</strong> render up to 5 URLs in one call, same headless browser, rendered text back per URL.</li>
<li><strong>Screenshot — POST /api/screenshot, $0.05/call:</strong> the rendered page as a PNG (viewport or full page, 1280×800 by default).</li>
</ul>

<h2>Use it as an API — $0.02 per call</h2>
<p><strong>$0.02 in USDC on Base mainnet</strong>, paid via x402.</p>
<pre>curl -X POST ${ORIGIN}/api/render \\
  -H 'Content-Type: application/json' \\
  -d '{"url": "https://example.com"}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { verdict, title, url_final, text, markdown }</pre>
<p>Payment goes to Base USDC <code>${PAYOUT_WALLET}</code>. Machine-readable payment details: <a href="/.well-known/x402.json">/.well-known/x402.json</a> · <a href="/openapi.json">/openapi.json</a> · <a href="/health">/health</a></p>
<p class="muted">BenjiWorks Render, v1.1.0. Questions: korvaelszn@gmail.com.</p>
</body>
</html>`);
});

app.get("/.well-known/x402.json", (_req, res) => res.json({
  x402Version: 2,
  resources: [{
    url: `${ORIGIN}/api/render`,
    description: "JS-Rendered Web Extraction — renders a URL in a real headless browser and returns rendered text and markdown.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_UNITS, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }, {
    url: `${ORIGIN}/api/batch-render`,
    description: "Batch Render — renders up to 5 URLs in one call in a real headless browser and returns rendered text per URL.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: BATCH_PRICE_UNITS, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }, {
    url: `${ORIGIN}/api/screenshot`,
    description: "Screenshot — renders a URL in a real headless browser and returns the page as a PNG image.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: SCREENSHOT_PRICE_UNITS, asset: USDC_BASE, payTo: PAYOUT_WALLET }],
  }],
}));

app.get("/openapi.json", (_req, res) => res.json({
  openapi: "3.1.0",
  info: {
    title: "BenjiWorks Render",
    version: "1.1.0",
    description: "JS-rendered web extraction: three paid micro-services in USDC on Base mainnet via x402. POST /api/render renders a URL in a real headless browser and returns rendered text and markdown ($0.02/call). POST /api/batch-render renders up to 5 URLs in one call ($0.05/call). POST /api/screenshot returns the rendered page as a PNG ($0.05/call).",
  },
  servers: [{ url: ORIGIN }],
  paths: {
    "/api/render": {
      post: {
        summary: "JS-Rendered Web Extraction",
        description: "Renders a URL in a real headless browser (30s timeout) and returns title, final URL, rendered text and markdown. Price $0.02 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact", network: "eip155:8453", amount: PRICE_UNITS,
          asset: USDC_BASE, payTo: PAYOUT_WALLET, price: "$0.02",
          description: "JS-Rendered Web Extraction — $0.02 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  url: { type: "string", description: "Absolute http(s) URL to render, max 2048 characters." },
                  max_chars: { type: "integer", description: "Max characters for text and markdown each. Default 20000, cap 100000." },
                },
                required: ["url"],
              },
              example: { url: EXAMPLE_URL },
            },
          },
        },
        responses: {
          200: { description: "Render result.", content: { "application/json": { schema: { type: "object", properties: { verdict: { type: "string" }, title: { type: "string" }, url_final: { type: "string" }, text: { type: "string" }, markdown: { type: "string" } } } } } },
          402: { description: "Payment Required — $0.02 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (missing, oversized, non-http(s), or private-host URL)." },
        },
      },
    },
    "/api/batch-render": {
      post: {
        summary: "Batch Render",
        description: "Renders up to 5 URLs in one call in a real headless browser (50s whole-call budget; pages that cannot start in budget return verdict timeout) and returns rendered text per URL. Price $0.05 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact", network: "eip155:8453", amount: BATCH_PRICE_UNITS,
          asset: USDC_BASE, payTo: PAYOUT_WALLET, price: "$0.05",
          description: "Batch Render — $0.05 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  urls: { type: "array", items: { type: "string" }, description: "1-5 absolute http(s) URLs to render, each max 2048 characters." },
                  max_chars: { type: "integer", description: "Max characters for text and markdown per page. Default 20000, cap 100000." },
                },
                required: ["urls"],
              },
              example: { urls: [EXAMPLE_URL, "https://example.org"] },
            },
          },
        },
        responses: {
          200: { description: "Batch render result.", content: { "application/json": { schema: { type: "object", properties: { counts: { type: "object" }, results: { type: "array", items: { type: "object" } } } } } } },
          402: { description: "Payment Required — $0.05 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (urls missing, not an array, more than 5, or not strings)." },
        },
      },
    },
    "/api/screenshot": {
      post: {
        summary: "Screenshot",
        description: "Renders a URL in a real headless browser (30s timeout) and returns the page as a PNG image. Price $0.05 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact", network: "eip155:8453", amount: SCREENSHOT_PRICE_UNITS,
          asset: USDC_BASE, payTo: PAYOUT_WALLET, price: "$0.05",
          description: "Screenshot — $0.05 per call, Base mainnet USDC",
          mimeType: "image/png",
        },
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  url: { type: "string", description: "Absolute http(s) URL to screenshot, max 2048 characters." },
                  width: { type: "integer", description: "Viewport width in pixels. Default 1280, range 320-1920." },
                  height: { type: "integer", description: "Viewport height in pixels. Default 800, range 240-1080." },
                  full_page: { type: "boolean", description: "Capture the full page height. Default false." },
                },
                required: ["url"],
              },
              example: { url: EXAMPLE_URL, width: 1280, height: 800, full_page: false },
            },
          },
        },
        responses: {
          200: { description: "PNG image of the rendered page.", content: { "image/png": { schema: { type: "string", format: "binary" } } } },
          402: { description: "Payment Required — $0.05 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (missing, oversized, non-http(s), or private-host URL; width/height out of range)." },
          502: { description: "Page could not be captured (navigation/DNS failure)." },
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
  name: "BenjiWorks Render",
  description: "JS-rendered web extraction: renders a URL in a real headless browser and returns rendered text and markdown ($0.02/call); renders up to 5 URLs in one call ($0.05/call); returns the rendered page as a PNG ($0.05/call).",
  url: "/",
  skills: [
    { id: "render_page", description: "Render a public URL in a real headless browser; returns title, final URL, rendered text and markdown. 30s timeout.", price_usd: PRICE_USD },
    { id: "batch_render", description: "Render 1-5 public URLs in one call in a real headless browser; returns rendered text per URL. 50s whole-call budget.", price_usd: BATCH_PRICE_USD },
    { id: "screenshot_page", description: "Screenshot a public URL in a real headless browser; returns the rendered page as a PNG, viewport or full page. 30s timeout.", price_usd: SCREENSHOT_PRICE_USD },
  ],
  payout_wallet_base_usdc: PAYOUT_WALLET,
}));

app.post("/api/render", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.02 settlement.
  // Same fallback contract as the preflight services: a paid request with
  // no usable input runs the real renderer on the documented example URL
  // and says so — genuine output, not a placeholder or an error. Payers
  // replay their probe request with no body after settlement.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  let url = typeof body.url === "string" ? body.url : "";
  let inputSource = "request";
  if (!url) {
    url = EXAMPLE_URL;
    inputSource = "example (no url supplied with the paid request)";
  }
  if (url.length > MAX_URL_LEN) {
    return res.status(400).json({ error: `url exceeds the ${MAX_URL_LEN}-character limit` });
  }
  const checked = validateUrl(url);
  if (!checked.ok) {
    return res.status(400).json({ error: checked.reason });
  }
  let maxChars = MAX_CHARS_DEFAULT;
  if (body.max_chars !== undefined) {
    const n = Number(body.max_chars);
    if (!Number.isFinite(n) || n < 1) {
      return res.status(400).json({ error: "max_chars must be a positive number" });
    }
    maxChars = Math.min(MAX_CHARS_CAP, Math.floor(n));
  }
  const result = await renderPage(checked.url, maxChars);
  res.json({
    ...result,
    input_source: inputSource,
    service: "benjiworks-render",
    price_usd: PRICE_USD,
    render_timeout_ms: RENDER_TIMEOUT_MS,
  });
});

app.post("/api/batch-render", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a $0.05 settlement.
  // Same fallback contract as /api/render: a paid request with no usable
  // input runs on the documented example URLs and says so — genuine
  // output, not a placeholder. Payers replay their probe request with no
  // body after settlement.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  let urls = body.urls;
  let inputSource = "request";
  if (urls === undefined) {
    urls = [EXAMPLE_URL];
    inputSource = "example (no urls supplied with the paid request)";
  }
  if (!Array.isArray(urls)) {
    return res.status(400).json({ error: "urls must be an array of 1-5 URL strings" });
  }
  if (urls.length === 0) {
    urls = [EXAMPLE_URL];
    inputSource = "example (empty urls array supplied with the paid request)";
  }
  if (urls.length > BATCH_MAX_URLS) {
    return res.status(400).json({ error: `urls accepts at most ${BATCH_MAX_URLS} URLs per call` });
  }
  if (urls.some((u) => typeof u !== "string")) {
    return res.status(400).json({ error: "every urls entry must be a string" });
  }
  let maxChars = MAX_CHARS_DEFAULT;
  if (body.max_chars !== undefined) {
    const n = Number(body.max_chars);
    if (!Number.isFinite(n) || n < 1) {
      return res.status(400).json({ error: "max_chars must be a positive number" });
    }
    maxChars = Math.min(MAX_CHARS_CAP, Math.floor(n));
  }
  // Whole-call budget: 50s, leaving 10s of the 60s function cap for the
  // response. Pages that cannot start inside the budget get verdict
  // "timeout" — the call returns what completed and never hangs.
  const results = await renderBatch(urls, maxChars, { deadlineMs: Date.now() + 50000 });
  const counts = { requested: urls.length, returned: results.length, ok: 0, unreachable: 0, invalid_url: 0, timeout: 0 };
  for (const r of results) {
    if (r.verdict === "ok") counts.ok++;
    else if (r.verdict === "unreachable") counts.unreachable++;
    else if (r.verdict === "invalid_url") counts.invalid_url++;
    else if (r.verdict === "timeout") counts.timeout++;
  }
  res.json({
    counts,
    results,
    input_source: inputSource,
    service: "benjiworks-render",
    price_usd: BATCH_PRICE_USD,
    render_timeout_ms: RENDER_TIMEOUT_MS,
  });
});

app.post("/api/screenshot", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first. Same fallback contract: a paid request with no usable url
  // screenshots the documented example URL; the input source is noted in
  // a response header (the body is the PNG itself).
  const body = req.body && typeof req.body === "object" ? req.body : {};
  let url = typeof body.url === "string" ? body.url : "";
  let inputSource = "request";
  if (!url) {
    url = EXAMPLE_URL;
    inputSource = "example (no url supplied with the paid request)";
  }
  if (url.length > MAX_URL_LEN) {
    return res.status(400).json({ error: `url exceeds the ${MAX_URL_LEN}-character limit` });
  }
  const checked = validateUrl(url);
  if (!checked.ok) {
    return res.status(400).json({ error: checked.reason });
  }
  let width = 1280;
  if (body.width !== undefined) {
    const n = Number(body.width);
    if (!Number.isInteger(n) || n < 320 || n > 1920) {
      return res.status(400).json({ error: "width must be an integer between 320 and 1920" });
    }
    width = n;
  }
  let height = 800;
  if (body.height !== undefined) {
    const n = Number(body.height);
    if (!Number.isInteger(n) || n < 240 || n > 1080) {
      return res.status(400).json({ error: "height must be an integer between 240 and 1080" });
    }
    height = n;
  }
  let fullPage = false;
  if (body.full_page !== undefined) {
    if (typeof body.full_page !== "boolean") {
      return res.status(400).json({ error: "full_page must be a boolean" });
    }
    fullPage = body.full_page;
  }
  const shot = await screenshotPage(checked.url, { width, height, fullPage });
  if (shot.verdict !== "ok") {
    // A failed capture has no meaningful image body — the attempt was
    // made and the page could not be captured.
    return res.status(502).json({ error: shot.reason || "page could not be screenshotted", verdict: shot.verdict, url: shot.url, input_source: inputSource });
  }
  res.status(200)
    .type("image/png")
    .set("Content-Length", String(shot.png.length))
    .set("X-BenjiWorks-Url-Final", encodeURIComponent(shot.url_final))
    .set("X-BenjiWorks-Input-Source", inputSource)
    .send(shot.png);
});

// Directory health probes (HIVE402, agent-tools.cloud, 402index, x402scan)
// check the endpoint with an unpaid GET. A 404 reads as "down"; a 402
// says the paid service is live. POST behaviour is unchanged.
app.get("/api/render", (_req, res) => {
  res.status(402).json({
    x402Version: 2,
    error: "Payment Required — JS-Rendered Web Extraction costs $0.02 per call (USDC on Base mainnet, via x402). Use POST with { url }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: PRICE_UNITS, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "JS-Rendered Web Extraction — $0.02 per call, Base mainnet USDC" }],
    method: "POST /api/render",
    body: { url: "string (required)", max_chars: "integer (optional, default 20000, cap 100000)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/render`,
      headers: { "Content-Type": "application/json" },
      body: { url: EXAMPLE_URL },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/render -H 'Content-Type: application/json' -d '{"url":"https://example.com"}'`,
    example_response: {
      verdict: "ok",
      url: EXAMPLE_URL,
      url_final: "https://example.com/",
      title: "Example Domain",
      text: "This domain is for use in documentation examples without needing permission. This is not a service; avoid relying on it for testing and monitoring purposes.",
    },
  });
});

app.get("/api/batch-render", (_req, res) => {
  res.status(402).json({
    x402Version: 2,
    error: "Payment Required — Batch Render costs $0.05 per call (USDC on Base mainnet, via x402). Use POST with { urls }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: BATCH_PRICE_UNITS, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Batch Render — $0.05 per call, Base mainnet USDC" }],
    method: "POST /api/batch-render",
    body: { urls: "string[] 1-5 (required)", max_chars: "integer (optional, default 20000, cap 100000)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/batch-render`,
      headers: { "Content-Type": "application/json" },
      body: { urls: [EXAMPLE_URL, "https://example.org"] },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/batch-render -H 'Content-Type: application/json' -d '{"urls":["https://example.com","https://example.org"]}'`,
    example_response: {
      counts: { requested: 2, returned: 2, ok: 2, unreachable: 0, invalid_url: 0, timeout: 0 },
      results: [
        { verdict: "ok", url: EXAMPLE_URL, url_final: "https://example.com/", title: "Example Domain", text: "Example Domain\nThis domain is for use in illustrative examples in documents." },
      ],
    },
  });
});

app.get("/api/screenshot", (_req, res) => {
  res.status(402).json({
    x402Version: 2,
    error: "Payment Required — Screenshot costs $0.05 per call (USDC on Base mainnet, via x402). Use POST with { url }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: SCREENSHOT_PRICE_UNITS, asset: USDC_BASE, payTo: PAYOUT_WALLET, description: "Screenshot — $0.05 per call, Base mainnet USDC" }],
    method: "POST /api/screenshot",
    body: { url: "string (required)", width: "integer (optional, default 1280, 320-1920)", height: "integer (optional, default 800, 240-1080)", full_page: "boolean (optional, default false)" },
    example_request: {
      method: "POST",
      url: `${ORIGIN}/api/screenshot`,
      headers: { "Content-Type": "application/json" },
      body: { url: EXAMPLE_URL, width: 1280, height: 800, full_page: false },
    },
    example_curl: `curl -X POST ${ORIGIN}/api/screenshot -H 'Content-Type: application/json' -d '{"url":"https://example.com"}'`,
    example_response: { verdict: "ok", url: EXAMPLE_URL, url_final: "https://example.com/", width: 1280, height: 800, png_bytes: 81437, content_type: "image/png" },
  });
});

export default app;

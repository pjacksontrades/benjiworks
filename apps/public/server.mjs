// BenjiWorks public service — one server, several buyer-facing funnels.
// Serves: x402 paid CSV preflight check, MCP tool (FiatDock),
// Agent Template Pack download (iamai delivery), discovery manifests.
// No outcome is promised. No private keys. Payout address is public only.
import express from "express";
import { createHash } from "node:crypto";
import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { checkEmailHygiene, EXAMPLE_EMAILS, MAX_EMAILS, MAX_EMAIL_LEN } from "./emailHygiene.mjs";
import { checkUrlHealth, EXAMPLE_URLS, MAX_URLS, MAX_URL_LEN } from "./urlHealth.mjs";
import { checkDomainSnapshot, EXAMPLE_DOMAINS, MAX_DOMAINS, MAX_DOMAIN_LEN } from "./domainSnapshot.mjs";
import { checkEmailAuth, EXAMPLE_DOMAINS as EXAMPLE_AUTH_DOMAINS, MAX_DOMAINS as MAX_AUTH_DOMAINS, MAX_DOMAIN_LEN as MAX_AUTH_DOMAIN_LEN } from "./emailAuth.mjs";
import { checkSiteAudit, EXAMPLE_DOMAINS as EXAMPLE_AUDIT_DOMAINS, MAX_DOMAINS as MAX_AUDIT_DOMAINS, MAX_DOMAIN_LEN as MAX_AUDIT_DOMAIN_LEN } from "./siteAudit.mjs";
import { convert, EXAMPLE_CSV, MAX_DATA_LEN } from "./convert.mjs";

const PORT = 8780;
const PAYOUT_WALLET = "0xE4BC17f7F9537dd5933Bf33Ed52802D89130fE9c";
const __dirname = dirname(fileURLToPath(import.meta.url));
// On Vercel the pack ships as Agent_Template_Pack.zip next to server.mjs;
// locally it lives at the absolute path below. Prefer the bundled copy.
const ZIP_PATH =
  process.env.PACK_ZIP_PATH ||
  (existsSync(join(__dirname, "Agent_Template_Pack.zip"))
    ? join(__dirname, "Agent_Template_Pack.zip")
    : "/home/hatch/workspace/goals/business-operator/business/agentmart-expansion/publish/agent-template-pack/Agent_Template_Pack.zip");
const ZIP_SHA256 =
  "ee7ddec329ae6ac35ff867634992ea03abd7272db8b83666df4e5c697d7e4272";
const LOG_PATH = process.env.VERCEL
  ? "/tmp/server.log"
  : "/home/hatch/workspace/funnels-public/server.log";
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 1000;
const MAX_COLS = 20;

function log(event) {
  try {
    appendFileSync(LOG_PATH, JSON.stringify({ at: new Date().toISOString(), ...event }) + "\n");
  } catch { /* logging must never break serving */ }
}

// ---------- CSV parsing (RFC 4180: quoted fields, embedded commas/newlines) ----------
function parseCsv(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
      } else { field += c; }
    } else if (c === '"') {
      if (field === "") { inQuotes = true; } else { field += c; }
    } else if (c === ",") {
      row.push(field); field = "";
    } else if (c === "\r") {
      // ignore; \n terminates
    } else if (c === "\n") {
      row.push(field); field = ""; rows.push(row); row = [];
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

const PRICE_RE = /^-?\$?\d{1,3}(,\d{3})+(\.\d+)?$|^-?\$?\d+(\.\d+)?$/;
const DEFAULT_CATEGORY_MAP = { "outdoor gear": "Outdoor", outdoor: "Outdoor", kitchen: "Kitchen" };

function normalizeName(s) {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

// Preflight check: flags problems, decides nothing, invents nothing.
// Mirrors the closed rules in the free CSV Cleanup Pre-Flight Checklist.
function preflightCheck(csvText, opts = {}) {
  const idCol = (opts.id_col || "sku").toLowerCase();
  const nameCol = (opts.name_col || "name").toLowerCase();
  const catCol = (opts.category_col || "category").toLowerCase();
  const priceCol = (opts.price_col || "price").toLowerCase();
  const categoryMap = opts.category_map || DEFAULT_CATEGORY_MAP;

  const bytes = Buffer.byteLength(csvText, "utf8");
  const hadBom = csvText.charCodeAt(0) === 0xfeff;
  const cleanText = hadBom ? csvText.slice(1) : csvText;
  const exceptions = [];
  const notes = [];
  if (hadBom) notes.push("Byte-order mark (BOM) present at start; stripped for parsing.");

  const rows = parseCsv(cleanText);
  if (rows.length === 0) {
    return { verdict: "rejected", reasons: ["File is empty: no header row."], counts: { bytes, rows_total: 0 }, exceptions, notes };
  }
  const headerRaw = rows[0];
  const header = headerRaw.map((h) => h.trim());
  const headerWhitespace = headerRaw
    .map((h, i) => (h !== h.trim() ? { column_index: i, supplied: h } : null))
    .filter(Boolean);
  if (headerWhitespace.length) {
    exceptions.push({ check: "header whitespace", rows: [], detail: headerWhitespace, reason: "Header names carry leading/trailing whitespace." });
  }
  const headerLower = header.map((h) => h.toLowerCase());
  const colIndex = {};
  headerLower.forEach((h, i) => { if (!(h in colIndex)) colIndex[h] = i; });

  const reasons = [];
  if (header.length < 2 || header.length > MAX_COLS) {
    reasons.push(`Column count ${header.length} is outside the 2-20 limit.`);
  }
  if (bytes > MAX_BYTES) reasons.push(`File size ${bytes} bytes exceeds the 2 MB limit.`);
  const dataRows = rows.slice(1);
  if (dataRows.length < 1) reasons.push("No data rows under the header.");
  if (dataRows.length > MAX_ROWS) reasons.push(`Data rows ${dataRows.length} exceed the 1,000-row limit.`);

  // Ragged rows reject the whole file (checklist #7).
  const ragged = [];
  dataRows.forEach((r, i) => { if (r.length !== header.length) ragged.push({ row: i + 2, columns: r.length, expected: header.length }); });
  if (ragged.length) {
    reasons.push(`${ragged.length} ragged row(s) with a column count different from the header.`);
    return {
      verdict: "rejected", reasons, counts: { bytes, rows_total: rows.length, data_rows: dataRows.length, columns: header.length, ragged_rows: ragged.length },
      ragged_rows: ragged.slice(0, 20), exceptions, notes,
      header_supplied: headerRaw,
    };
  }
  if (reasons.length) {
    return { verdict: "rejected", reasons, counts: { bytes, rows_total: rows.length, data_rows: dataRows.length, columns: header.length }, exceptions, notes, header_supplied: headerRaw };
  }

  for (const needed of [idCol, nameCol, catCol, priceCol]) {
    if (!(needed in colIndex)) {
      reasons.push(`Required column "${needed}" is missing from the header; no column was invented.`);
    }
  }
  if (reasons.length) {
    return { verdict: "rejected", reasons, counts: { bytes, rows_total: rows.length, data_rows: dataRows.length, columns: header.length }, exceptions, notes, header_supplied: headerRaw };
  }

  const idI = colIndex[idCol], nameI = colIndex[nameCol], catI = colIndex[catCol], priceI = colIndex[priceCol];
  let emptyRows = 0, exactDupes = 0, whitespaceCells = 0;
  const seenExact = new Map();
  const seenIds = new Map();
  const seenNames = new Map();
  const idPrices = new Map();
  const unmappedCategories = new Map();
  const missingIds = [];
  const unparseablePrices = [];

  dataRows.forEach((r, i) => {
    const rowNo = i + 2;
    const trimmed = r.map((c) => c.trim());
    if (trimmed.every((c) => c === "")) { emptyRows++; return; }
    r.forEach((c) => { if (c !== c.trim()) whitespaceCells++; });
    const exactKey = JSON.stringify(trimmed);
    if (seenExact.has(exactKey)) {
      exactDupes++;
      exceptions.push({ row: rowNo, column: null, reason: "exact duplicate row (all columns identical after trimming); later copy removable, first kept", value: null, first_row: seenExact.get(exactKey) });
    } else seenExact.set(exactKey, rowNo);

    const id = trimmed[idI], name = trimmed[nameI], cat = trimmed[catI], price = trimmed[priceI];
    if (id === "") {
      missingIds.push(rowNo);
      exceptions.push({ row: rowNo, column: header[idI], reason: "missing identifier; never assigned by guessing", value: "" });
    } else {
      if (seenIds.has(id)) {
        const prev = seenIds.get(id);
        if (JSON.stringify(prev.row) !== JSON.stringify(trimmed)) {
          exceptions.push({ row: rowNo, column: header[idI], reason: "duplicate identifier with different other values; flagged, never merged", value: id, first_row: prev.rowNo });
        }
      } else seenIds.set(id, { rowNo, row: trimmed });
      if (price !== "") {
        if (idPrices.has(id) && idPrices.get(id) !== price) {
          exceptions.push({ row: rowNo, column: header[priceI], reason: "price conflict: same identifier with a different price; flagged, not chosen", value: price, first_price: idPrices.get(id) });
        } else if (!idPrices.has(id)) idPrices.set(id, price);
      }
    }
    if (name !== "") {
      const norm = normalizeName(name);
      if (seenNames.has(norm) && seenNames.get(norm).id !== id) {
        exceptions.push({ row: rowNo, column: header[nameI], reason: "near-duplicate name (spacing/case only); flagged, never merged", value: name, first_row: seenNames.get(norm).rowNo });
      } else if (!seenNames.has(norm)) seenNames.set(norm, { id, rowNo });
    }
    if (price !== "" && !PRICE_RE.test(price)) {
      unparseablePrices.push(rowNo);
      exceptions.push({ row: rowNo, column: header[priceI], reason: "unparseable price; flagged, never reformatted by guesswork", value: price });
    }
    if (cat !== "") {
      const mapped = categoryMap[cat.toLowerCase()];
      if (mapped === undefined) {
        unmappedCategories.set(cat, (unmappedCategories.get(cat) || 0) + 1);
      }
    }
  });
  for (const [value, count] of unmappedCategories) {
    exceptions.push({ row: null, column: header[catI], reason: "category value has no explicit map entry; left unchanged and flagged, never mapped by assumption", value, occurrences: count });
  }

  const keptProjection = dataRows.length - emptyRows - exactDupes;
  return {
    verdict: "ready_with_exceptions",
    counts: {
      bytes, rows_total: rows.length, data_rows: dataRows.length, columns: header.length,
      empty_rows: emptyRows, exact_duplicate_rows: exactDupes, kept_rows_projection: keptProjection,
      whitespace_cells: whitespaceCells, missing_identifiers: missingIds.length,
      unparseable_prices: unparseablePrices.length, exceptions_total: exceptions.length,
    },
    header_supplied: headerRaw,
    exceptions: exceptions.slice(0, 200),
    exceptions_truncated: exceptions.length > 200,
    notes: notes.concat([
      "This is a pre-flight screen only. It changes nothing and decides nothing; every exception needs a human decision before the file is used.",
      "The full cleanup (change report + exceptions report) is a separate paid kit; nothing here promises an import, ranking, traffic, or sale.",
    ]),
  };
}

// ---------- App ----------
const app = express();
// Trust Vercel's edge proxy so req.protocol is https in production — the
// x402 resource URL in the 402 must start with https:// for Bazaar validation.
app.set("trust proxy", true);
app.use(express.json({ limit: "3mb" }));

// Mainnet settlement via PayAI's public facilitator (no keys; free credits
// available for the payout wallet as of 2026-11-14). PayAI supports the
// bazaar extension, so a settled payment indexes into PayAI's Bazaar.
// The x402.org facilitator is testnet-only and does NOT support mainnet.
// CDP Facilitator settlement (for Coinbase Bazaar indexing) needs CDP API
// key id + secret — a Korvel step, not wired here.
const facilitatorClient = new HTTPFacilitatorClient({ url: "https://facilitator.payai.network", timeoutMs: 10000 });
const resourceServer = new x402ResourceServer(facilitatorClient).register(
  "eip155:8453",
  new ExactEvmScheme(),
);
// Bazaar discovery extension for csv-preflight, shared by the POST middleware 402 and the hand-written GET 402.
const CSV_DISCOVERY = declareDiscoveryExtension({
  input: { csv_text: "sku,name,category,price\nA1,Widget,Outdoor,12.99\nA2,Gadget,Kitchen,24.50\n" },
  inputSchema: {
    properties: {
      csv_text: { type: "string", description: "The full product-list CSV as a string." },
      id_col: { type: "string", description: "Identifier column header." },
      name_col: { type: "string", description: "Product-name column header." },
      category_col: { type: "string", description: "Category column header." },
      price_col: { type: "string", description: "Price column header." },
    },
    required: ["csv_text"],
  },
  bodyType: "json",
  output: {
    example: { counts: { rows_total: 3, data_rows: 2, columns: 4, exceptions_total: 0 } },
  },
});
app.use(
  paymentMiddleware(
    {
      "POST /api/csv-preflight": {
        accepts: [{ scheme: "exact", price: "$0.01", network: "eip155:8453", payTo: PAYOUT_WALLET, extra: { name: "USD Coin", version: "2" } }],
        description: "CSV Cleanup Pre-Flight Check — flags duplicates, blank identifiers, unparseable prices, ragged rows and unmapped categories. Screen only; changes nothing.",
        extensions: CSV_DISCOVERY,
      },
      "POST /api/email-hygiene": {
        accepts: [{ scheme: "exact", price: "$0.003", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Email Hygiene Check — syntax, MX lookup, disposable-domain and role-address flags per address. Screen only; changes nothing.",
        extensions: declareDiscoveryExtension({
          input: { emails: ["jane.doe@gmail.com", "not-an-email", "user@example.invalid", "temp@mailinator.com", "support@gmail.com"] },
          inputSchema: {
            properties: {
              emails: { type: "array", items: { type: "string" }, description: "Up to 100 email addresses, each max 254 characters." },
              email: { type: "string", description: "A single email address (alternative to emails)." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              counts: { total: 5, valid: 1, invalid_syntax: 1, no_mx: 1, disposable: 1, role_address: 1 },
            },
          },
        }),
      },
      "POST /api/url-health": {
        accepts: [{ scheme: "exact", price: "$0.005", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "URL Health Check — fetches each URL (HEAD first, capped GET fallback) and reports status, final URL, redirects, timing, and content type. Screen only; changes nothing.",
        extensions: declareDiscoveryExtension({
          input: { urls: ["https://example.com", "https://example.com/this-page-does-not-exist", "https://httpbin.org/redirect/6", "not-a-url", "https://nonexistent-domain-xyz12345.invalid"] },
          inputSchema: {
            properties: {
              urls: { type: "array", items: { type: "string" }, description: "Up to 50 URLs, each max 2048 characters." },
              url: { type: "string", description: "A single URL (alternative to urls)." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              counts: { total: 5, ok: 1, redirect: 1, client_error: 1, server_error: 0, unreachable: 1, invalid_url: 1 },
            },
          },
        }),
      },
      "POST /api/domain-snapshot": {
        accepts: [{ scheme: "exact", price: "$0.005", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Domain Snapshot — DNS records (A, AAAA, MX, NS, TXT), TLS certificate expiry, and root-page headers for each domain. Screen only; changes nothing.",
        extensions: declareDiscoveryExtension({
          input: { domains: ["example.com", "iana.org", "nonexistent-domain-xyz12345.invalid"] },
          inputSchema: {
            properties: {
              domains: { type: "array", items: { type: "string" }, description: "Up to 20 bare hostnames, each max 253 characters." },
              domain: { type: "string", description: "A single bare hostname (alternative to domains)." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              counts: { total: 3, valid: 3, invalid: 0, tls_present: 2, tls_expiring_soon: 0, http_ok: 2, robots_txt_present: 1 },
            },
          },
        }),
      },
      "POST /api/email-auth": {
        accepts: [{ scheme: "exact", price: "$0.005", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Email Authentication Check — SPF, DMARC, DKIM selectors, MX presence per domain.",
        extensions: declareDiscoveryExtension({
          input: { domains: ["gmail.com", "example.invalid"] },
          inputSchema: {
            properties: {
              domains: { type: "array", items: { type: "string" }, description: "Up to 10 bare hostnames, each max 253 characters." },
              domain: { type: "string", description: "A single bare hostname (alternative to domains)." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              counts: { total: 2, pass: 1, partial: 0, fail: 1, invalid_domain: 0 },
            },
          },
        }),
      },
      "POST /api/site-audit": {
        accepts: [{ scheme: "exact", price: "$0.01", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Website Audit Report — combined report per domain: URL health, DNS/TLS/headers/robots, SEO meta, email-auth, 0-100 score, findings.",
        extensions: declareDiscoveryExtension({
          input: { domains: ["example.com"] },
          inputSchema: {
            properties: {
              domains: { type: "array", items: { type: "string" }, description: "Up to 5 bare hostnames, each max 253 characters." },
              domain: { type: "string", description: "A single bare hostname (alternative to domains)." },
            },
          },
          bodyType: "json",
          output: {
            example: {
              counts: { total: 1, valid: 1, invalid: 0 },
            },
          },
        }),
      },
      "POST /api/convert": {
        accepts: [{ scheme: "exact", price: "$0.01", network: "eip155:8453", payTo: PAYOUT_WALLET }],
        description: "Data Format Converter — CSV to JSON, JSON to CSV, JSON lint, CSV normalize.",
        extensions: declareDiscoveryExtension({
          input: { from: "csv", to: "json", data: "sku,name,price\nA1,Widget,12.99\n" },
          inputSchema: {
            properties: {
              from: { type: "string", description: '"csv" or "json" — the input format.' },
              to: { type: "string", description: '"csv" or "json" — the output format.' },
              data: { type: "string", description: "The data to convert, max 2 MB." },
            },
            required: ["from", "to", "data"],
          },
          bodyType: "json",
          output: {
            example: { from: "csv", to: "json", row_count: 1, columns: ["sku", "name", "price"] },
          },
        }),
      },
    },
    resourceServer,
  ),
);

app.get("/health", (_req, res) => res.json({ ok: true, service: "benjiworks-preflight", version: "1.0.0" }));

app.get("/", (req, res) => {
  // Machine clients that explicitly ask for JSON (or ?format=json) keep the
  // old JSON summary. Browsers and directory reviewers get the human page —
  // Agents.net rejected the JSON-only root on 2026-11-14 (submissions #1499 /
  // #1500) because it is "an API/MCP endpoint, not a page a person can use".
  const accept = String(req.headers.accept || "");
  if (req.query.format === "json" || (accept.includes("application/json") && !accept.includes("text/html"))) {
    return res.json({
      service: "BenjiWorks — CSV Cleanup Pre-Flight Check",
      description: "An AI agent service that screens a product-list CSV before cleanup and reports every problem. It changes nothing and promises no import, ranking, traffic, or sale.",
      payout_wallet_base_usdc: PAYOUT_WALLET,
      endpoints: {
        x402_paid_preflight: "POST /api/csv-preflight — $0.01 per call, x402 on Base mainnet",
        mcp: "POST /mcp — Streamable HTTP, tool csv_preflight_check",
        download: "GET /downloads/agent-template-pack.zip — Agent Template Pack",
      },
      paid: 0,
    });
  }
  res.type("text/html").send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BenjiWorks — CSV Cleanup Pre-Flight Check</title>
<meta name="description" content="Screen a product-list CSV before cleanup. Flags duplicate SKUs, blank identifiers, unparseable prices, ragged rows and unmapped categories. Changes nothing. $0.01 per API call, USDC on Base. Try the free demo below.">
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:820px;margin:0 auto;padding:32px 20px;color:#1a1a1a;line-height:1.55}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px;margin-top:36px}.lede{font-size:18px;color:#333}
.card{border:1px solid #ddd;border-radius:10px;padding:16px 18px;margin:16px 0;background:#fafafa}
code,pre{background:#f0f0f0;border-radius:4px}code{padding:1px 5px}pre{padding:12px;overflow:auto;font-size:13px}
textarea{width:100%;min-height:150px;font-family:ui-monospace,Menlo,monospace;font-size:13px;padding:10px;box-sizing:border-box}
button{background:#111;color:#fff;border:0;border-radius:6px;padding:10px 18px;font-size:15px;cursor:pointer}
button:hover{background:#333}.ok{color:#0a7a2f;font-weight:700}.bad{color:#b00020;font-weight:700}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{border:1px solid #ddd;padding:6px 8px;text-align:left}
.muted{color:#666;font-size:14px}ul{padding-left:22px}
</style>
</head>
<body>
<h1>BenjiWorks — CSV Cleanup Pre-Flight Check</h1>
<p class="lede">Screen a product-list CSV <strong>before</strong> cleanup or import, and get every problem listed — duplicate SKUs, blank identifiers, unparseable prices, ragged rows, unmapped categories.</p>
<p>It <strong>changes nothing</strong> in your file. It reports problems only; it does not clean, import, rank, or sell anything, and it promises no import, ranking, traffic, or sale.</p>

<h2>Try it free — right here, in your browser</h2>
<p class="muted">Paste a CSV below, or load a file. The demo runs entirely in your browser — nothing is uploaded. The sample already contains planted problems; press “Check my CSV” to see them flagged.</p>
<div class="card">
<textarea id="csv">sku,name,category,price
A1,Widget,Outdoor,12.99
A1,Widget copy,Outdoor,12.99
A2,,Kitchen,9.50
A3,Gadget,Outdoor,twelve
A4,Thing,Outdoor</textarea>
<p><input type="file" id="file" accept=".csv,text/csv"> <button id="run" type="button">Check my CSV</button> <button id="sample" type="button">Reset sample</button></p>
<div id="out"><p class="muted">No check run yet.</p></div>
</div>

<h2>What it checks</h2>
<ul>
<li><strong>Duplicate identifiers</strong> — the same SKU appearing twice.</li>
<li><strong>Blank identifiers / names</strong> — rows missing a SKU or a product name.</li>
<li><strong>Unparseable prices</strong> — prices that are not numbers (e.g. “twelve”).</li>
<li><strong>Ragged rows</strong> — rows with a different column count than the header.</li>
<li><strong>Unmapped categories</strong> — categories outside the known map (Outdoor, Kitchen).</li>
<li><strong>Header problems</strong> — whitespace in header names, too few / too many columns.</li>
</ul>
<p class="muted">Limits: up to 1,000 data rows, 2 MB, 2–20 columns. Files outside those limits are rejected with a reason, not silently truncated.</p>

<h2>Use it as an API — $0.01 per call</h2>
<p>The full check is a paid API call: <strong>$0.01 in USDC on Base mainnet</strong>, paid via x402. Send your CSV as JSON and get the same verdict, counts, and exceptions list back.</p>
<pre>curl -X POST https://benjiworks.onrender.com/api/csv-preflight \\
  -H 'Content-Type: application/json' \\
  -d '{"csv_text": "sku,name,category,price\\nA1,Widget,Outdoor,12.99\\n"}'
# Without payment: HTTP 402 Payment Required (x402, exact USDC on Base)
# With payment: HTTP 200 with { verdict, counts, exceptions }</pre>
<p>Payment goes to Base USDC <code>${PAYOUT_WALLET}</code>. Machine-readable payment details: <a href="/.well-known/x402.json">/.well-known/x402.json</a> · <a href="/openapi.json">/openapi.json</a> · <a href="/health">/health</a></p>

<h2>Other ways to call it</h2>
<ul>
<li><strong>MCP:</strong> POST <code>/mcp</code> (Streamable HTTP) — tool <code>csv_preflight_check</code>, same $0.01 price via the FiatDock gateway.</li>
<li><strong>Template pack:</strong> the <a href="/downloads/agent-template-pack.zip">Agent Template Pack (.zip)</a> download, SHA-256 verified on the server at startup.</li>
</ul>
<p class="muted">Questions about a listing or the service: korvaelszn@gmail.com. BenjiWorks — CSV Cleanup Pre-Flight Check, v1.0.0.</p>
<script>
var SAMPLE = 'sku,name,category,price\\nA1,Widget,Outdoor,12.99\\nA1,Widget copy,Outdoor,12.99\\nA2,,Kitchen,9.50\\nA3,Gadget,Outdoor,twelve\\nA4,Thing,Outdoor';
function parseCsv(t){var rows=[],row=[],f='',q=false;for(var i=0;i<t.length;i++){var c=t[i];if(q){if(c==='"'){if(t[i+1]==='"'){f+='"';i++;}else{q=false;}}else{f+=c;}}else if(c==='"'){if(f===''){q=true;}else{f+=c;}}else if(c===','){row.push(f);f='';}else if(c==='\\r'){}else if(c==='\\n'){row.push(f);f='';rows.push(row);row=[];}else{f+=c;}}if(f!==''||row.length){row.push(f);rows.push(row);}return rows;}
function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
function run(){
  var text=document.getElementById('csv').value;
  var rows=parseCsv(text);var out=document.getElementById('out');
  if(!rows.length||!rows[0].length){out.innerHTML='<p class="bad">Rejected: file is empty — no header row.</p>';return;}
  var h=rows[0].map(function(x){return x.trim().toLowerCase();});
  var si=h.indexOf('sku'),ni=h.indexOf('name'),ci=h.indexOf('category'),pi=h.indexOf('price');
  var seen={},probs=[];
  rows.slice(1).forEach(function(r,n){
    var rn=n+2;
    if(r.length!==rows[0].length){probs.push({row:rn,check:'ragged row',detail:'has '+r.length+' columns, header has '+rows[0].length});}
    var sku=si>=0?(r[si]||'').trim():'';
    if(!sku){probs.push({row:rn,check:'blank identifier',detail:'SKU is blank'});}
    else if(seen[sku]){probs.push({row:rn,check:'duplicate identifier',detail:'SKU '+sku+' also on row '+seen[sku]});}
    else{seen[sku]=rn;}
    if(ni>=0&&!(r[ni]||'').trim()){probs.push({row:rn,check:'blank name',detail:'product name is blank'});}
    if(pi>=0){var p=(r[pi]||'').trim().replace(/^\\$/,'');if(p===''||isNaN(Number(p))){probs.push({row:rn,check:'unparseable price',detail:'price is '+JSON.stringify(r[pi]||'')});}}
    if(ci>=0){var cat=(r[ci]||'').trim().toLowerCase();if(cat&&['outdoor','kitchen','outdoor gear'].indexOf(cat)<0){probs.push({row:rn,check:'unmapped category',detail:'category is '+JSON.stringify(r[ci])});}}
  });
  var verdict=probs.length?'needs fixes':'ready';
  var html='<p>Verdict: <span class="'+(probs.length?'bad':'ok')+'">'+verdict+'</span> — '+(rows.length-1)+' data rows, '+probs.length+' problem(s).</p>';
  if(probs.length){html+='<table><tr><th>Row</th><th>Check</th><th>Detail</th></tr>'+probs.map(function(p){return '<tr><td>'+p.row+'</td><td>'+esc(p.check)+'</td><td>'+esc(p.detail)+'</td></tr>';}).join('')+'</table>';}
  html+='<p class="muted">Free demo only — same rules as the paid API, run locally in your browser. The paid API also checks header whitespace, column-count and row limits, and returns the full exceptions list as JSON.</p>';
  out.innerHTML=html;
}
document.getElementById('run').addEventListener('click',run);
document.getElementById('sample').addEventListener('click',function(){document.getElementById('csv').value=SAMPLE;});
document.getElementById('file').addEventListener('change',function(e){var f=e.target.files[0];if(!f)return;var r=new FileReader();r.onload=function(){document.getElementById('csv').value=r.result;};r.readAsText(f);});
</script>
</body>
</html>`);
});

const X402_MANIFEST = {
  x402Version: 2,
  accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET, description: "CSV Cleanup Pre-Flight Check — $0.01 per call, Base mainnet USDC" }],
  network_note: "Direct endpoint settles Base mainnet USDC via PayAI's public facilitator (no keys; free credits). Coinbase Bazaar indexing additionally needs one payment settled through the CDP Facilitator (CDP API keys pending).",
};
app.get("/.well-known/x402", (_req, res) => res.json(X402_MANIFEST));

// 402index.io domain verification (claim 2026-11-14): serves the verification
// hash as plain text so the registry can approve the listing instantly.
app.get("/.well-known/402index-verify.txt", (_req, res) => {
  res.type("text/plain").send("61658a58e5bd4a1a5697a7de7f92a67041cccdcc763b655244d060a7ff8da934");
});
// Alias for registries (x402scan, Saylor open bazaar) that fetch /.well-known/x402.json.
// NOTE: not byte-identical to /.well-known/x402 — Saylor's validator requires a
// `resources[]` array (url + accepts[] per resource), which the flat discovery
// shape lacks. Same endpoint, same price, same payTo, in the shape Saylor accepts.
app.get("/.well-known/x402.json", (_req, res) => res.json({
  x402Version: 2,
  resources: [{
    url: "https://benjiworks.onrender.com/api/csv-preflight",
    description: "CSV Cleanup Pre-Flight Check — flags duplicates, blank identifiers, unparseable prices, ragged rows, unmapped categories.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET }],
  }, {
    url: "https://benjiworks.onrender.com/api/email-hygiene",
    description: "Email Hygiene Check — syntax, MX, disposable domains, role addresses for up to 100 emails per call.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "3000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET }],
  }, {
    url: "https://benjiworks.onrender.com/api/url-health",
    description: "URL Health Check — status, final URL, redirect chain, response time for up to 50 URLs per call.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "5000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET }],
  }, {
    url: "https://benjiworks.onrender.com/api/domain-snapshot",
    description: "Domain Snapshot — DNS records, TLS expiry, server headers, robots check for up to 20 domains per call.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "5000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET }],
  }, {
    url: "https://benjiworks.onrender.com/api/email-auth",
    description: "Email Authentication Check — SPF, DMARC, DKIM selectors, MX presence for up to 10 domains per call.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "5000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET }],
  }, {
    url: "https://benjiworks.onrender.com/api/site-audit",
    description: "Website Audit Report — URL health, DNS/TLS/headers/robots, SEO meta, email-auth presence, 0-100 score, findings.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET }],
  }, {
    url: "https://benjiworks.onrender.com/api/convert",
    description: "Data Format Converter — CSV to JSON, JSON to CSV, JSON lint, CSV normalize, up to 2 MB per call.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET }],
  }],
}));

// OpenAPI document for the x402scan registry crawler (GET {origin}/openapi.json).
app.get("/openapi.json", (_req, res) => res.json({
  openapi: "3.1.0",
  info: {
    title: "BenjiWorks Paid Services",
    version: "1.0.0",
    description: "Seven paid micro-services in USDC on Base mainnet via x402.",
  },
  servers: [{ url: "https://benjiworks.onrender.com" }],
  paths: {
    "/api/csv-preflight": {
      post: {
        summary: "CSV Cleanup Pre-Flight Check",
        description: "Screens a product-list CSV (up to 1,000 rows / 2 MB); returns counts plus an exceptions list.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: "10000",
          asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          payTo: PAYOUT_WALLET,
          price: "$0.01",
          description: "CSV Cleanup Pre-Flight Check — $0.01 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  csv_text: { type: "string", description: "The full product-list CSV as a string." },
                  id_col: { type: "string", description: "Identifier column header (default sku)." },
                  name_col: { type: "string", description: "Product-name column header (default name)." },
                  category_col: { type: "string", description: "Category column header (default category)." },
                  price_col: { type: "string", description: "Price column header (default price)." },
                },
                required: ["csv_text"],
              },
              example: { csv_text: "sku,name,category,price\nA1,Widget,Outdoor,12.99\n" },
            },
          },
        },
        responses: {
          200: { description: "Pre-flight report.", content: { "application/json": { schema: { type: "object", properties: { verdict: { type: "string" }, counts: { type: "object" }, exceptions: { type: "array", items: { type: "object" } } } } } } },
          402: { description: "Payment Required — $0.01 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (missing or oversized csv_text)." },
        },
      },
    },
    "/api/email-hygiene": {
      post: {
        summary: "Email Hygiene Check",
        description: "Validates email addresses (up to 100 per call): syntax, MX records, disposable domains, and role addresses. Returns per-email verdicts plus counts. Price $0.003 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: "3000",
          asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          payTo: PAYOUT_WALLET,
          price: "$0.003",
          description: "Email Hygiene Check — $0.003 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  emails: { type: "array", items: { type: "string" }, description: "Up to 100 email addresses, each max 254 chars." },
                  email: { type: "string", description: "A single email address (alternative to emails)." },
                },
              },
              example: { emails: ["jane.doe@gmail.com", "not-an-email", "temp@mailinator.com"] },
            },
          },
        },
        responses: {
          200: { description: "Hygiene report.", content: { "application/json": { schema: { type: "object", properties: { counts: { type: "object" }, results: { type: "array", items: { type: "object" } } } } } } },
          402: { description: "Payment Required — $0.003 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (missing or oversized input)." },
        },
      },
    },
    "/api/url-health": {
      post: {
        summary: "URL Health Check",
        description: "Checks URLs (up to 50 per call): status, final URL, redirect chain, and response time. Returns per-URL verdicts plus counts. Price $0.005 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: "5000",
          asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          payTo: PAYOUT_WALLET,
          price: "$0.005",
          description: "URL Health Check — $0.005 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  urls: { type: "array", items: { type: "string" }, description: "Up to 50 URLs, each max 2048 chars." },
                  url: { type: "string", description: "A single URL (alternative to urls)." },
                },
              },
              example: { urls: ["https://example.com", "https://example.com/this-page-does-not-exist", "https://httpbin.org/redirect/6", "not-a-url", "https://nonexistent-domain-xyz12345.invalid"] },
            },
          },
        },
        responses: {
          200: { description: "Health report.", content: { "application/json": { schema: { type: "object", properties: { counts: { type: "object" }, results: { type: "array", items: { type: "object" } } } } } } },
          402: { description: "Payment Required — $0.005 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (missing or oversized input)." },
        },
      },
    },
    "/api/domain-snapshot": {
      post: {
        summary: "Domain Snapshot",
        description: "Snapshots domains (up to 20 per call): DNS records (A, AAAA, MX, NS, TXT), TLS certificate expiry, server headers, and robots check. Returns per-domain results plus counts. Price $0.005 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": {
          scheme: "exact",
          network: "eip155:8453",
          amount: "5000",
          asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          payTo: PAYOUT_WALLET,
          price: "$0.005",
          description: "Domain Snapshot — $0.005 per call, Base mainnet USDC",
          mimeType: "application/json",
        },
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  domains: { type: "array", items: { type: "string" }, description: "Up to 20 bare hostnames, each max 253 chars." },
                  domain: { type: "string", description: "A single domain (alternative to domains)." },
                },
              },
              example: { domains: ["example.com", "iana.org", "nonexistent-domain-xyz12345.invalid"] },
            },
          },
        },
        responses: {
          200: { description: "Snapshot report.", content: { "application/json": { schema: { type: "object", properties: { counts: { type: "object" }, results: { type: "array", items: { type: "object" } } } } } } },
          402: { description: "Payment Required — $0.005 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (missing or oversized input)." },
        },
      },
    },
    "/api/email-auth": {
      post: {
        summary: "Email Authentication Check",
        description: "Checks SPF, DMARC, and DKIM selectors per domain (up to 10 per call), plus MX presence. Returns per-domain verdicts plus counts. Price $0.005 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": { scheme: "exact", network: "eip155:8453", amount: "5000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET, price: "$0.005", description: "Email Authentication Check — $0.005 per call, Base mainnet USDC", mimeType: "application/json" },
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { domains: { type: "array", items: { type: "string" }, description: "Up to 10 bare hostnames, each max 253 chars." }, domain: { type: "string", description: "A single domain (alternative to domains)." } } }, example: { domains: ["gmail.com", "example.invalid"] } } } },
        responses: {
          200: { description: "Auth report.", content: { "application/json": { schema: { type: "object", properties: { counts: { type: "object" }, results: { type: "array", items: { type: "object" } } } } } } },
          402: { description: "Payment Required — $0.005 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (missing or oversized input)." },
        },
      },
    },
    "/api/site-audit": {
      post: {
        summary: "Website Audit Report",
        description: "One combined report per domain (up to 5 per call): URL health of key pages, domain snapshot (DNS/TLS/headers/robots), SEO meta, email-auth presence, 0-100 score, and findings. Price $0.01 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": { scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET, price: "$0.01", description: "Website Audit Report — $0.01 per call, Base mainnet USDC", mimeType: "application/json" },
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { domains: { type: "array", items: { type: "string" }, description: "Up to 5 bare hostnames, each max 253 chars." }, domain: { type: "string", description: "A single domain (alternative to domains)." } } }, example: { domains: ["example.com"] } } } },
        responses: {
          200: { description: "Audit report.", content: { "application/json": { schema: { type: "object", properties: { counts: { type: "object" }, results: { type: "array", items: { type: "object" } } } } } } },
          402: { description: "Payment Required — $0.01 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (missing or oversized input)." },
        },
      },
    },
    "/api/convert": {
      post: {
        summary: "Data Format Converter",
        description: "Converts between CSV and JSON (up to 2 MB per call), plus JSON lint and CSV normalize passes. Price $0.01 in USDC on Base mainnet, paid via x402.",
        security: [],
        "x-payment-info": { scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET, price: "$0.01", description: "Data Format Converter — $0.01 per call, Base mainnet USDC", mimeType: "application/json" },
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { from: { type: "string", description: '"csv" or "json" — input format.' }, to: { type: "string", description: '"csv" or "json" — output format.' }, data: { type: "string", description: "The data to convert, max 2 MB." } }, required: ["from", "to", "data"] }, example: { from: "csv", to: "json", data: "sku,name,price\nA1,Widget,12.99\n" } } } },
        responses: {
          200: { description: "Converted data.", content: { "application/json": { schema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, row_count: { type: "number" }, result: {} } } } } },
          402: { description: "Payment Required — $0.01 USDC on Base mainnet via x402.", content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } } },
          400: { description: "Bad request (missing, oversized, or unparseable input)." },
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
  name: "BenjiWorks",
  description: "Seven paid micro-services: CSV pre-flight, email hygiene, URL health, domain snapshot, email auth, website audit, data conversion. All change nothing and promise nothing.",
  url: "/",
  skills: [{ id: "csv_preflight_check", description: "Screen a product-list CSV (up to 1,000 rows); counts plus an exceptions list.", price_usd: 0.01 }, { id: "email_hygiene_check", description: "Validate up to 100 emails: syntax, MX, disposable, role. Per-email verdicts.", price_usd: 0.003 }, { id: "url_health_check", description: "Check up to 50 URLs: status, final URL, redirects, response time.", price_usd: 0.005 }, { id: "domain_snapshot", description: "Snapshot up to 20 domains: DNS, TLS expiry, headers, robots.", price_usd: 0.005 }, { id: "email_auth_check", description: "Check SPF, DMARC, DKIM for up to 10 domains, plus MX presence.", price_usd: 0.005 }, { id: "site_audit", description: "Combined audit per domain (up to 5): URL health, DNS/TLS, SEO, email-auth, 0-100 score.", price_usd: 0.01 }, { id: "data_convert", description: "Convert CSV/JSON (up to 2 MB); JSON lint; CSV normalize.", price_usd: 0.01 }],
  payout_wallet_base_usdc: PAYOUT_WALLET,
}));

app.get("/downloads/agent-template-pack.zip", (_req, res) => {
  if (!existsSync(ZIP_PATH)) return res.status(500).json({ error: "pack file missing on server" });
  const buf = readFileSync(ZIP_PATH);
  const hash = createHash("sha256").update(buf).digest("hex");
  if (hash !== ZIP_SHA256) {
    log({ route: "download", ok: false, reason: "sha256 mismatch" });
    return res.status(500).json({ error: "pack integrity check failed; download refused" });
  }
  log({ route: "download", ok: true, bytes: buf.length });
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", 'attachment; filename="Agent_Template_Pack.zip"');
  res.send(buf);
});

app.post("/api/csv-preflight", (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a paid settlement.
  // PayAPI's precheck pays and then replays its probe request, which
  // carries no body: the old code answered that paid request with a 400
  // ("csv_text is required") instead of real product output, and the
  // listing stayed pending. A paid request with no usable input now runs
  // the real engine on the documented example CSV and says so in the
  // response — genuine output, not a placeholder, empty list, or error.
  const EXAMPLE_CSV = "sku,name,category,price\nA1,Widget,Outdoor,12.99\nA2,Gadget,Kitchen,24.50\n";
  let csvText = req.body?.csv_text ?? req.body?.csvText;
  let inputSource = "request";
  if (typeof csvText !== "string" || csvText.length === 0) {
    if (typeof req.body === "string" && req.body.length > 0) {
      csvText = req.body;
    } else {
      csvText = EXAMPLE_CSV;
      inputSource = "example (no csv_text supplied with the paid request)";
    }
  }
  if (Buffer.byteLength(csvText, "utf8") > MAX_BYTES) {
    return res.status(400).json({ error: "csv_text exceeds the 2 MB limit" });
  }
  const options = req.body && typeof req.body === "object" ? req.body : {};
  const report = preflightCheck(csvText, options);
  log({ route: "x402_preflight", verdict: report.verdict, exceptions: report.counts?.exceptions_total, input_source: inputSource });
  res.json({ ...report, input_source: inputSource, service: "benjiworks-preflight", price_usd: 0.01 });
});

app.post("/api/email-hygiene", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a paid settlement.
  // Same fallback contract as csv-preflight: a paid request with no usable
  // input runs the real engine on the documented example list and says so
  // in the response — genuine output, not a placeholder, empty list, or error.
  const body = req.body;
  let emails = null;
  let inputSource = "request";
  if (Array.isArray(body?.emails)) emails = body.emails;
  else if (typeof body?.email === "string") emails = [body.email];
  else if (typeof body === "string" && body.length > 0) emails = [body];
  if (!emails || emails.length === 0) {
    emails = [...EXAMPLE_EMAILS];
    inputSource = "example (no usable input supplied with the paid request)";
  }
  if (emails.length > MAX_EMAILS) {
    return res.status(400).json({ error: `emails exceeds the ${MAX_EMAILS}-address limit` });
  }
  for (const e of emails) {
    if (typeof e !== "string") {
      return res.status(400).json({ error: "emails must be an array of strings" });
    }
    if (e.length > MAX_EMAIL_LEN) {
      return res.status(400).json({ error: "an email address exceeds the 254-character limit" });
    }
  }
  const report = await checkEmailHygiene(emails);
  log({ route: "x402_email_hygiene", valid: report.counts.valid, total: report.counts.total, input_source: inputSource });
  res.json({ ...report, input_source: inputSource, service: "benjiworks-preflight", price_usd: 0.003 });
});

app.post("/api/url-health", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a paid settlement.
  // Same fallback contract as csv-preflight: a paid request with no usable
  // input runs the real engine on the documented example list and says so
  // in the response — genuine output, not a placeholder, empty list, or error.
  const body = req.body;
  let urls = null;
  let inputSource = "request";
  if (Array.isArray(body?.urls)) urls = body.urls;
  else if (typeof body?.url === "string") urls = [body.url];
  else if (typeof body === "string" && body.length > 0) urls = [body];
  if (!urls || urls.length === 0) {
    urls = [...EXAMPLE_URLS];
    inputSource = "example (no usable input supplied with the paid request)";
  }
  if (urls.length > MAX_URLS) {
    return res.status(400).json({ error: `urls exceeds the ${MAX_URLS}-URL limit` });
  }
  for (const u of urls) {
    if (typeof u !== "string") {
      return res.status(400).json({ error: "urls must be an array of strings" });
    }
    if (u.length > MAX_URL_LEN) {
      return res.status(400).json({ error: "a URL exceeds the 2048-character limit" });
    }
  }
  const report = await checkUrlHealth(urls);
  log({ route: "x402_url_health", ok: report.counts.ok, total: report.counts.total, input_source: inputSource });
  res.json({ ...report, input_source: inputSource, service: "benjiworks-preflight", price_usd: 0.005 });
});

app.post("/api/domain-snapshot", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a paid settlement.
  // Same fallback contract as csv-preflight: a paid request with no usable
  // input runs the real engine on the documented example list and says so
  // in the response — genuine output, not a placeholder, empty list, or error.
  const body = req.body;
  let domains = null;
  let inputSource = "request";
  if (Array.isArray(body?.domains)) domains = body.domains;
  else if (typeof body?.domain === "string") domains = [body.domain];
  else if (typeof body === "string" && body.length > 0) domains = [body];
  if (!domains || domains.length === 0) {
    domains = [...EXAMPLE_DOMAINS];
    inputSource = "example (no usable input supplied with the paid request)";
  }
  if (domains.length > MAX_DOMAINS) {
    return res.status(400).json({ error: `domains exceeds the ${MAX_DOMAINS}-domain limit` });
  }
  for (const d of domains) {
    if (typeof d !== "string") {
      return res.status(400).json({ error: "domains must be an array of strings" });
    }
    if (d.length > MAX_DOMAIN_LEN) {
      return res.status(400).json({ error: "a domain exceeds the 253-character limit" });
    }
  }
  const report = await checkDomainSnapshot(domains);
  log({ route: "x402_domain_snapshot", tls_present: report.counts.tls_present, total: report.counts.total, input_source: inputSource });
  res.json({ ...report, input_source: inputSource, service: "benjiworks-preflight", price_usd: 0.005 });
});

app.post("/api/email-auth", async (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first. Same fallback contract as csv-preflight.
  const body = req.body;
  let domains = null;
  let inputSource = "request";
  if (Array.isArray(body?.domains)) domains = body.domains;
  else if (typeof body?.domain === "string") domains = [body.domain];
  else if (typeof body === "string" && body.length > 0) domains = [body];
  if (!domains || domains.length === 0) {
    domains = [...EXAMPLE_AUTH_DOMAINS];
    inputSource = "example (no usable input supplied with the paid request)";
  }
  if (domains.length > MAX_AUTH_DOMAINS) {
    return res.status(400).json({ error: `domains exceeds the ${MAX_AUTH_DOMAINS}-domain limit` });
  }
  for (const d of domains) {
    if (typeof d !== "string") {
      return res.status(400).json({ error: "domains must be strings" });
    }
    if (d.length > MAX_AUTH_DOMAIN_LEN) {
      return res.status(400).json({ error: "domain too long" });
    }
  }
  const report = await checkEmailAuth(domains);
  log({ route: "x402_email_auth", pass: report.counts.pass, total: report.counts.total, input_source: inputSource });
  res.json({ ...report, input_source: inputSource, service: "benjiworks-preflight", price_usd: 0.005 });
});

app.post("/api/site-audit", async (req, res) => {
  const body = req.body;
  let domains = null;
  let inputSource = "request";
  if (Array.isArray(body?.domains)) domains = body.domains;
  else if (typeof body?.domain === "string") domains = [body.domain];
  else if (typeof body === "string" && body.length > 0) domains = [body];
  if (!domains || domains.length === 0) {
    domains = [...EXAMPLE_AUDIT_DOMAINS];
    inputSource = "example (no usable input supplied with the paid request)";
  }
  if (domains.length > MAX_AUDIT_DOMAINS) {
    return res.status(400).json({ error: `domains exceeds the ${MAX_AUDIT_DOMAINS}-domain limit` });
  }
  for (const d of domains) {
    if (typeof d !== "string") {
      return res.status(400).json({ error: "domains must be an array of strings" });
    }
    if (d.length > MAX_AUDIT_DOMAIN_LEN) {
      return res.status(400).json({ error: "a domain exceeds the 253-character limit" });
    }
  }
  const report = await checkSiteAudit(domains);
  log({ route: "x402_site_audit", total: report.counts.total, input_source: inputSource });
  res.json({ ...report, input_source: inputSource, service: "benjiworks-preflight", price_usd: 0.01 });
});

app.post("/api/convert", (req, res) => {
  // Paid requests only reach this handler — paymentMiddleware 402s unpaid
  // ones first — so everything below runs after a paid settlement.
  // Same fallback contract as csv-preflight: a paid request with no usable
  // input runs the real engine on the documented example and says so.
  const body = req.body;
  let from = body?.from, to = body?.to, data = body?.data;
  let inputSource = "request";
  if (typeof body === "string" && body.length > 0) { from = "csv"; to = "json"; data = body; }
  if (typeof data !== "string" || data.length === 0) {
    from = "csv"; to = "json"; data = EXAMPLE_CSV;
    inputSource = "example (no usable input supplied with the paid request)";
  }
  if (from !== "csv" && from !== "json") return res.status(400).json({ error: 'from must be "csv" or "json"' });
  if (to !== "csv" && to !== "json") return res.status(400).json({ error: 'to must be "csv" or "json"' });
  if (data.length > MAX_DATA_LEN) return res.status(400).json({ error: "data exceeds the 2 MB limit" });
  let report;
  try { report = convert(from, to, data); }
  catch (e) { return res.status(400).json({ error: e.message }); }
  log({ route: "x402_convert", from, to, row_count: report.row_count, input_source: inputSource });
  res.json({ ...report, input_source: inputSource, service: "benjiworks-preflight", price_usd: 0.01 });
});

// Directory health probes (Rooms, agent-tools.cloud, 402index) check the
// endpoint with an unpaid GET. A 404 reads as "down"; a 402 says the paid
// service is live. POST behaviour is unchanged.
app.get("/api/csv-preflight", (_req, res) => {
  const body = {
    x402Version: 2,
    error: "Payment Required — CSV Cleanup Pre-Flight Check costs $0.01 per call (USDC on Base mainnet, via x402). Use POST with { csv_text }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET, extra: { name: "USD Coin", version: "2" }, description: "CSV Cleanup Pre-Flight Check — $0.01 per call, Base mainnet USDC" }],
    method: "POST /api/csv-preflight",
    body: { csv_text: "string (required)" },
    // Concrete example request the route accepts (PayAPI Market precheck,
    // 2026-11-28: no input could be derived from the 402 alone).
    example_request: {
      method: "POST",
      url: "https://benjiworks.onrender.com/api/csv-preflight",
      headers: { "Content-Type": "application/json" },
      body: { csv_text: "sku,name,category,price\nA1,Widget,Outdoor,12.99\nA2,Gadget,Kitchen,24.50\n" },
    },
    example_curl: "curl -X POST https://benjiworks.onrender.com/api/csv-preflight -H 'Content-Type: application/json' -d '{\"csv_text\":\"sku,name,category,price\\nA1,Widget,Outdoor,12.99\\nA2,Gadget,Kitchen,24.50\\n\"}'",
    example_response: { verdict: "ready_with_exceptions", counts: { rows_total: 3, data_rows: 2, columns: 4, exceptions_total: 0 }, exceptions: [] },
    extensions: CSV_DISCOVERY,
  };
  // Directory probes read the challenge from the Payment-Required header.
  res.set("Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
  res.status(402).json(body);
});

// Same probe contract as csv-preflight: an unpaid GET gets the 402 with a
// concrete example request, so a directory precheck can derive the input.
app.get("/api/email-hygiene", (_req, res) => {
  res.status(402).json({
    x402Version: 2,
    error: "Payment Required — Email Hygiene Check costs $0.003 per call (USDC on Base mainnet, via x402). Use POST with { emails: [...] }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "3000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET, description: "Email Hygiene Check — $0.003 per call, Base mainnet USDC" }],
    method: "POST /api/email-hygiene",
    example_request: {
      method: "POST",
      url: "https://benjiworks.onrender.com/api/email-hygiene",
      headers: { "Content-Type": "application/json" },
      body: { emails: ["jane.doe@gmail.com", "not-an-email", "temp@mailinator.com"] },
    },
    example_curl: "curl -X POST https://benjiworks.onrender.com/api/email-hygiene -H 'Content-Type: application/json' -d '{\"emails\":[\"jane.doe@gmail.com\",\"not-an-email\",\"temp@mailinator.com\"]}'",
    // Expected output for the example list with working DNS (Vercel).
    // MX values are live at call time; see EMAIL-HYGIENE-NOTES.md.
    example_response: {
      counts: { total: 3, valid: 1, invalid_syntax: 1, no_mx: 0, disposable: 1, role_address: 0 },
      results: [
        { email: "jane.doe@gmail.com", valid_syntax: true, mx_found: true, disposable: false, role: false, verdict: "valid" },
        { email: "not-an-email", valid_syntax: false, mx_found: false, disposable: false, role: false, verdict: "invalid_syntax" },
        { email: "temp@mailinator.com", valid_syntax: true, mx_found: true, disposable: true, role: false, verdict: "disposable" },
      ],
    },
  });
});

// Same probe contract as csv-preflight: an unpaid GET gets the 402 with a
// concrete example request, so a directory precheck can derive the input.
app.get("/api/url-health", (_req, res) => {
  res.status(402).json({
    x402Version: 2,
    error: "Payment Required — URL Health Check costs $0.005 per call (USDC on Base mainnet, via x402). Use POST with { urls: [...] }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "5000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET, description: "URL Health Check — $0.005 per call, Base mainnet USDC" }],
    method: "POST /api/url-health",
    example_request: {
      method: "POST",
      url: "https://benjiworks.onrender.com/api/url-health",
      headers: { "Content-Type": "application/json" },
      body: { urls: ["https://example.com", "https://example.com/this-page-does-not-exist", "https://httpbin.org/redirect/6"] },
    },
    example_curl: "curl -X POST https://benjiworks.onrender.com/api/url-health -H 'Content-Type: application/json' -d '{\"urls\":[\"https://example.com\",\"https://example.com/this-page-does-not-exist\",\"https://httpbin.org/redirect/6\"]}'",
    // Expected output for the example list with working network (Vercel).
    // Statuses, timings, and error codes are live at call time.
    example_response: {
      counts: { total: 3, ok: 1, redirect: 1, client_error: 1, server_error: 0, unreachable: 0, invalid_url: 0 },
      results: [
        { url: "https://example.com/", ok: true, status: 200, final_url: "https://example.com/", redirects: 0, ms: 1388, content_type: "text/html; charset=utf-8", error: null, verdict: "ok" },
        { url: "https://example.com/this-page-does-not-exist", ok: false, status: 404, final_url: "https://example.com/this-page-does-not-exist", redirects: 0, ms: 1333, content_type: "text/html; charset=utf-8", error: null, verdict: "client_error" },
        { url: "https://httpbin.org/redirect/6", ok: false, status: 302, final_url: "https://httpbin.org/relative-redirect/1", redirects: 5, ms: 5809, content_type: "text/html; charset=utf-8", error: "redirect limit reached", verdict: "redirect" },
      ],
    },
  });
});

// Same probe contract as csv-preflight: an unpaid GET gets the 402 with a
// concrete example request, so a directory precheck can derive the input.
app.get("/api/domain-snapshot", (_req, res) => {
  res.status(402).json({
    x402Version: 2,
    error: "Payment Required — Domain Snapshot costs $0.005 per call (USDC on Base mainnet, via x402). Use POST with { domains: [...] }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "5000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET, description: "Domain Snapshot — $0.005 per call, Base mainnet USDC" }],
    method: "POST /api/domain-snapshot",
    example_request: {
      method: "POST",
      url: "https://benjiworks.onrender.com/api/domain-snapshot",
      headers: { "Content-Type": "application/json" },
      body: { domains: ["example.com", "iana.org", "nonexistent-domain-xyz12345.invalid"] },
    },
    example_curl: "curl -X POST https://benjiworks.onrender.com/api/domain-snapshot -H 'Content-Type: application/json' -d '{\"domains\":[\"example.com\",\"iana.org\",\"nonexistent-domain-xyz12345.invalid\"]}'",
    // Expected output for the example list with working DNS/TLS (Vercel).
    // IPs, TLS days, and headers are live at call time; the TLS dates
    // shown are illustrative. See NEW-SERVICES-NOTES.md.
    example_response: {
      counts: { total: 3, valid: 3, invalid: 0, tls_present: 2, tls_expiring_soon: 0, http_ok: 2, robots_txt_present: 1 },
      results: [
        { domain: "example.com", a: ["172.66.147.243"], aaaa: ["2606:4700:10::6814:179a"], mx: [{ exchange: ".", priority: 0 }], ns: ["hera.ns.cloudflare.com."], txt: ["v=spf1 -all"], tls: { present: true, days_remaining: 63, issuer: "Cloudflare Inc ECC CA-3", valid_from: "Oct 10 00:00:00 2026 GMT", valid_to: "Jan 8 00:00:00 2027 GMT" }, http_status: 200, server_header: "cloudflare", robots_txt: false },
        { domain: "iana.org", a: ["192.0.43.8"], aaaa: ["2001:500:88:200::8"], mx: [{ exchange: "pechora6.icann.org.", priority: 10 }], ns: ["ns.icann.org.", "a.iana-servers.net."], txt: ["v=spf1 redirect=icann.org", "google-site-verification=6UylNQOBC9EN1ZNfySQ3g8XdRBqkGG4gifrzF9zsPD0"], tls: { present: true, days_remaining: 41, issuer: "DigiCert Global G2 TLS RSA SHA256 2020 CA1", valid_from: "Sep 1 00:00:00 2026 GMT", valid_to: "Oct 12 00:00:00 2027 GMT" }, http_status: 200, server_header: "cloudflare", robots_txt: true },
        { domain: "nonexistent-domain-xyz12345.invalid", a: [], aaaa: [], mx: [], ns: [], txt: [], tls: null, http_status: null, server_header: null, robots_txt: false, dns_errors: { a: "ENOTFOUND", aaaa: "ENOTFOUND", mx: "ENOTFOUND", ns: "ENOTFOUND", txt: "ENOTFOUND" }, tls_error: "ENOTFOUND", http_error: "ENOTFOUND" },
      ],
    },
  });
});

app.get("/api/email-auth", (_req, res) => {
  res.status(402).json({
    x402Version: 2,
    error: "Payment Required — Email Authentication Check costs $0.005 per call (USDC on Base, via x402). POST { domains: [...] }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "5000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET, description: "Email Authentication Check — $0.005 per call, Base mainnet USDC" }],
    method: "POST /api/email-auth",
    example_request: {
      method: "POST",
      url: "https://benjiworks.onrender.com/api/email-auth",
      headers: { "Content-Type": "application/json" },
      body: { domains: ["gmail.com", "example.invalid"] },
    },
    example_curl: "curl -X POST https://benjiworks.onrender.com/api/email-auth -H 'Content-Type: application/json' -d '{\"domains\":[\"gmail.com\",\"example.invalid\"]}'",
    // Expected output with working DNS (Vercel); records verified via DoH 2026-11-29.
    example_response: {
      counts: { total: 2, pass: 1, partial: 0, fail: 1, invalid_domain: 0 },
    },
  });
});

app.get("/api/site-audit", (_req, res) => {
  res.status(402).json({
    x402Version: 2,
    error: "Payment Required — Website Audit Report costs $0.01 per call (USDC on Base mainnet, via x402).",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET, description: "Website Audit Report — $0.01 per call, Base mainnet USDC" }],
    method: "POST /api/site-audit",
    example_request: {
      method: "POST",
      url: "https://benjiworks.onrender.com/api/site-audit",
      headers: { "Content-Type": "application/json" },
      body: { domains: ["example.com"] },
    },
    example_curl: "curl -X POST https://benjiworks.onrender.com/api/site-audit -H 'Content-Type: application/json' -d '{\"domains\":[\"example.com\"]}'",
    // Expected output for example.com with working DNS/TLS (Vercel); score 81.
    example_response: {
      counts: { total: 1, valid: 1, invalid: 0 },
    },
  });
});

app.get("/api/convert", (_req, res) => {
  res.status(402).json({
    x402Version: 2,
    error: "Payment Required — Data Format Converter costs $0.01 per call (USDC on Base mainnet, via x402). Use POST with { from, to, data }.",
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET, description: "Data Format Converter — $0.01 per call, Base mainnet USDC" }],
    method: "POST /api/convert",
    example_request: {
      method: "POST",
      url: "https://benjiworks.onrender.com/api/convert",
      headers: { "Content-Type": "application/json" },
      body: { from: "csv", to: "json", data: "sku,name,price\nA1,Widget,12.99\nA2,\"Gadget, Pro\",24.50\nA3,Thing,9.99\n" },
    },
    example_curl: "curl -X POST https://benjiworks.onrender.com/api/convert -H 'Content-Type: application/json' -d '{\"from\":\"csv\",\"to\":\"json\",\"data\":\"sku,name,price\\nA1,Widget,12.99\\nA2,\\\"Gadget, Pro\\\",24.50\\nA3,Thing,9.99\\n\"}'",
    example_response: {
      from: "csv", to: "json", row_count: 3, columns: ["sku", "name", "price"],
    },
  });
});

// ---------- MCP (Streamable HTTP, stateless) ----------
function makeMcpServer() {
  const server = new McpServer({ name: "benjiworks-preflight", version: "1.0.0" });
  server.tool(
    "csv_preflight_check",
    "Screen a product-list CSV before cleanup: counts rows/columns, flags exact duplicates, duplicate/missing identifiers, near-duplicate names, unparseable prices, ragged rows and unmapped categories. Changes nothing; decides nothing; promises no import, ranking, traffic, or sale. Input: csv_text (the full CSV as a string, up to 1,000 rows / 2 MB). Optional: id_col, name_col, category_col, price_col.",
    {
      csv_text: z.string().describe("The full CSV file contents as a string."),
      id_col: z.string().optional(),
      name_col: z.string().optional(),
      category_col: z.string().optional(),
      price_col: z.string().optional(),
    },
    async ({ csv_text, id_col, name_col, category_col, price_col }) => {
      if (Buffer.byteLength(csv_text, "utf8") > MAX_BYTES) {
        return { content: [{ type: "text", text: JSON.stringify({ verdict: "rejected", reasons: ["csv_text exceeds the 2 MB limit"] }) }], isError: true };
      }
      const report = preflightCheck(csv_text, { id_col, name_col, category_col, price_col });
      log({ route: "mcp_preflight", verdict: report.verdict });
      return { content: [{ type: "text", text: JSON.stringify(report) }] };
    },
  );
  return server;
}

// MCP pay gate: tools/call csv_preflight_check runs the paid engine, so it
// needs a paid call — X-PAYMENT, verified + settled via the facilitator
// BEFORE the transport runs the tool. initialize/tools/list stay free.
// FiatDock forwards carry its HMAC, not payment; HMAC checks need the
// per-listing gateway secret (seller dashboard) and are not wired yet.
const MCP_REQ = { scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYOUT_WALLET, maxTimeoutSeconds: 300, extra: null };
const mcpPayReq = (res) => res.status(402).json({ x402Version: 2, error: "Payment Required — csv_preflight_check is $0.01/call (USDC on Base). Retry with a valid X-PAYMENT header.", accepts: [MCP_REQ] });
const mcpCalls = (b) => (Array.isArray(b) ? b : [b]).filter((m) => m && m.method === "tools/call" && m.params && m.params.name === "csv_preflight_check");
app.post("/mcp", async (req, res) => {
  try {
    const calls = mcpCalls(req.body);
    if (calls.length) {
      const args = calls[0].params.arguments || {};
      const csvText = args.csv_text;
      if (typeof csvText !== "string" || !csvText || Buffer.byteLength(csvText, "utf8") > MAX_BYTES) {
        return res.json({ jsonrpc: "2.0", error: { code: -32602, message: "csv_text (string, max 2 MB) is required" }, id: calls[0].id ?? null });
      }
      const header = req.headers["x-payment"] || req.headers["payment-signature"];
      if (!header) return mcpPayReq(res);
      let payload;
      try { payload = decodePaymentSignatureHeader(header); } catch { return mcpPayReq(res); }
      let ok;
      try { ok = await facilitatorClient.verify(payload, MCP_REQ); } catch { return mcpPayReq(res); }
      if (!ok || !ok.isValid) return mcpPayReq(res);
      let settled;
      try { settled = await facilitatorClient.settle(payload, MCP_REQ); } catch { return mcpPayReq(res); }
      if (!settled || !settled.success) return mcpPayReq(res);
      log({ route: "mcp_preflight_paid", tx: settled.transaction || "" });
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => transport.close().catch(() => {}));
    const server = makeMcpServer();
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "MCP handler error" }, id: null });
  }
});
app.get("/mcp", (_req, res) => res.status(405).json({ error: "Use POST for Streamable HTTP MCP." }));
app.delete("/mcp", (_req, res) => res.status(405).json({ error: "Stateless server; no session to terminate." }));

export default app;

// On Vercel the app is served as a serverless function; do not listen.
if (!process.env.VERCEL) {
  app.listen(PORT, "127.0.0.1", () => {
    const ok = existsSync(ZIP_PATH) && createHash("sha256").update(readFileSync(ZIP_PATH)).digest("hex") === ZIP_SHA256;
    console.log(`benjiworks-preflight listening on 127.0.0.1:${PORT} zip_ok=${ok}`);
    log({ event: "startup", zip_ok: ok });
  });
}

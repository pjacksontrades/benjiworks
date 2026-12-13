// BenjiWorks Holiday Guide — free SEO/landing site.
// Plain HTML pages with real live holiday data, fetched server-side at
// request time from the same keyless public sources as the paid
// BenjiWorks APIs. No payment code on this app (free content), no
// accounts, no tracking, no JS framework. Each guide page links to the
// matching paid API for agents that want the same data as a call.
// Data is never invented: where a source fails, the page says so.
import express from "express";
import { getDeals, getDelivery, getReturns, getHours, getCrypto, getMarket, esc, fmtDate, fmtMoney, fmtPct, daysLeft, todayIso } from "./guide.mjs";

const ORIGIN = "https://benjiworks.onrender.com";
const PAYOUT_WALLET = "0xE4BC17f7F9537dd5933Bf33Ed52802D89130fE9c";
const CONTACT = "korvaelszn@gmail.com";

const APIS = {
  deals: { name: "Holiday Deals Feed", route: "POST /api/holiday-deals", url: "https://benjiworks.onrender.com/api/holiday-deals", price: "$0.01", amount: "10000", input: '{"query": "airpods", "limit": 10}' },
  delivery: { name: "Christmas Delivery Cutoff Check", route: "POST /api/christmas-delivery", url: "https://benjiworks.onrender.com/api/christmas-delivery", price: "$0.01", amount: "10000", input: '{"retailers": ["amazon", "walmart", "target", "bestbuy"], "deliver_by": "2026-12-24"}' },
  returns: { name: "Holiday Return Deadline Check", route: "POST /api/holiday-return-deadline", url: "https://benjiworks.onrender.com/api/holiday-return-deadline", price: "$0.01", amount: "10000", input: '{"retailers": ["amazon", "walmart", "target", "bestbuy", "apple", "nike"]}' },
  hours: { name: "Holiday Store Hours Check", route: "POST /api/holiday-store-hours", url: "https://benjiworks.onrender.com/api/holiday-store-hours", price: "$0.01", amount: "10000", input: '{"retailers": ["walmart", "target", "bestbuy", "costco"], "dates": ["2026-12-25", "2027-01-01"]}' },
  crypto: { name: "Crypto Year-End Check", route: "POST /api/crypto-year-end", url: "https://benjiworks.onrender.com/api/crypto-year-end", price: "$0.005", amount: "5000", input: '{"tokens": ["BTC", "ETH"]}' },
  market: { name: "Year-End Market Check", route: "POST /api/year-end-market", url: "https://benjiworks.onrender.com/api/year-end-market", price: "$0.005", amount: "5000", input: '{"tickers": ["SPY", "QQQ", "DIA", "IWM"]}' },
  weather: { name: "Holiday Travel Weather Forecast Check", route: "POST /api/holiday-travel-weather", url: "https://benjiworks.onrender.com/api/holiday-travel-weather", price: "$0.01", amount: "10000", input: '{"places": [{"name": "New York"}, {"name": "Chicago"}], "date": "2026-12-24"}' },
  alerts: { name: "Holiday Storm Alerts", route: "POST /api/holiday-storm-alerts", url: "https://benjiworks.onrender.com/api/holiday-storm-alerts", price: "$0.01", amount: "10000", input: '{"places": [{"name": "Denver"}]}' },
  wallet: { name: "Base Wallet Portfolio", route: "POST /api/base-wallet-portfolio", url: "https://benjiworks.onrender.com/api/base-wallet-portfolio", price: "$0.01", amount: "10000", input: '{"wallet": "0x..."}' },
};

const app = express();
app.set("trust proxy", true);

function layout({ title, description, path, body, updated, robots, extraJsonLd }) {
  const nav = `<nav><a href="/">Holiday Guide</a> · <a href="/deals">Deals</a> · <a href="/delivery-cutoffs">Delivery Cutoffs</a> · <a href="/return-deadlines">Return Deadlines</a> · <a href="/store-hours">Store Hours</a> · <a href="/crypto-year-end">Crypto Year-End</a> · <a href="/market-year-end">Market Year-End</a></nav>`;
  const jsonLd = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: title,
    description,
    url: ORIGIN + path,
    isPartOf: { "@type": "WebSite", name: "BenjiWorks Holiday Guide", url: ORIGIN },
  });
  // Extra structured-data blocks (e.g. an ItemList on the index) render
  // as separate script tags so the base WebPage block is untouched.
  const extraJsonLdScript = extraJsonLd ? extraJsonLd.map((o) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`).join("\n") : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${robots ? `<meta name="robots" content="${esc(robots)}">\n` : ""}<link rel="canonical" href="${ORIGIN}${path}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="BenjiWorks Holiday Guide">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${ORIGIN}${path}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<script type="application/ld+json">${jsonLd}</script>
${extraJsonLdScript}
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:860px;margin:0 auto;padding:28px 20px;color:#1a1a1a;line-height:1.55}
nav{font-size:14px;margin-bottom:24px;color:#555}nav a{color:#0b5fff}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px;margin-top:36px}h3{font-size:17px;margin:22px 0 6px}
.lede{font-size:18px;color:#333}.muted{color:#666;font-size:14px}
table{border-collapse:collapse;width:100%;margin:12px 0}th,td{border:1px solid #ddd;padding:8px 10px;text-align:left;vertical-align:top;font-size:15px}th{background:#f4f4f4}
code,pre{background:#f0f0f0;border-radius:4px}code{padding:1px 5px}pre{padding:12px;overflow:auto;font-size:13px}
.badge{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;font-weight:600}
.open{background:#dff2df;color:#145a14}.passed{background:#f6dddd;color:#7a1f1f}.today{background:#fff3cd;color:#664d03}
.fallback{background:#fff3cd;color:#664d03}.live{background:#dff2df;color:#145a14}.unpub{background:#eee;color:#555}
.pos{color:#145a14}.neg{color:#7a1f1f}
.apibox{border:1px solid #ccd6ff;background:#f5f7ff;border-radius:8px;padding:16px;margin-top:36px}
footer{margin-top:48px;padding-top:16px;border-top:1px solid #ddd;color:#666;font-size:14px}
ul{padding-left:22px}
</style>
</head>
<body>
${nav}
${body}
<footer>
<p>BenjiWorks Holiday Guide — free pages, live data, updated ${updated ? esc(updated) : "at page load"}. Data is fetched from the retailers', carriers', and public sources named on each page; where a source cannot be read, the page says so instead of inventing a number. This is not investment advice. Questions: ${CONTACT}.</p>
<p><a href="/">All guides</a> · <a href="/sitemap.xml">Sitemap</a> · <a href="/robots.txt">robots.txt</a> · <a href="/llms.txt">llms.txt (for agents)</a></p>
</footer>
</body>
</html>`;
}

function agentBox(key, blurb) {
  const a = APIS[key];
  return `<section class="apibox">
<h2>For agents — same data as an API call</h2>
<p>${blurb}</p>
<p><strong>${esc(a.name)}</strong> — <code>${esc(a.route)}</code> — <strong>${a.price} per call</strong>, exact USDC on Base (eip155:8453) via x402, paid to <code>${PAYOUT_WALLET}</code>.</p>
<pre>curl -X POST ${a.url} \\
  -H 'Content-Type: application/json' \\
  -d '${a.input}'
# Without payment: HTTP 402 Payment Required
# With payment: HTTP 200 with the same data as this page</pre>
<p class="muted">Full API: <a href="${a.url.replace(/\/api\/.*$/, "/")}">${a.url.replace(/\/api\/.*$/, "/")}</a> · <a href="${a.url.replace(/\/api\/.*$/, "/.well-known/x402.json")}">x402 discovery</a></p>
</section>`;
}

function updatedNow(iso) {
  return new Date(iso || Date.now()).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
}

const GUIDES = [
  { path: "/deals", title: "Today's Hottest Holiday Deals", desc: "Live holiday deals with real prices from Slickdeals and DealNews — what is actually on sale right now, and where." },
  { path: "/delivery-cutoffs", title: "Christmas Delivery Cutoffs 2026", desc: "Last days to order and ship for delivery by Christmas — USPS, UPS, FedEx, and what each major retailer actually says." },
  { path: "/return-deadlines", title: "Holiday Return Deadlines 2026–27", desc: "How long you have to return a holiday purchase at Amazon, Walmart, Target, Best Buy, Apple, and Nike." },
  { path: "/store-hours", title: "Holiday Store Hours: Christmas Day & New Year's Day", desc: "Is this store open on Christmas Day or New Year's Day, and what are the hours? Live from each retailer's own published schedule." },
  { path: "/crypto-year-end", title: "Crypto Year-End 2026: BTC & ETH", desc: "Bitcoin and Ethereum in December 2026 — price, December-to-date, year-to-date, and how December 2025 did." },
  { path: "/market-year-end", title: "Year-End Market Check: SPY, QQQ, DIA, IWM", desc: "Live quotes for the big index ETFs plus the Santa-rally read — the 7-trading-day window vs its prior-5-year average." },
];

const OTHER_APIS = [
  ["CSV Preflight", "POST /api/csv-preflight", "$0.01", "https://benjiworks.onrender.com"],
  ["Email Hygiene", "POST /api/email-hygiene", "$0.003", "https://benjiworks.onrender.com"],
  ["URL Health", "POST /api/url-health", "$0.005", "https://benjiworks.onrender.com"],
  ["Domain Snapshot", "POST /api/domain-snapshot", "$0.005", "https://benjiworks.onrender.com"],
  ["Email Authentication Check", "POST /api/email-auth", "$0.005", "https://benjiworks.onrender.com"],
  ["Website Audit Report", "POST /api/site-audit", "$0.01", "https://benjiworks.onrender.com"],
  ["Data Format Converter", "POST /api/convert", "$0.01", "https://benjiworks.onrender.com"],
  ["Base New-Pair Tracker", "POST /api/base-new-pairs", "$0.02", "https://benjiworks.onrender.com"],
  ["Base Whale Watcher", "POST /api/base-whale", "$0.02", "https://benjiworks.onrender.com"],
  ["Base Token Price", "POST /api/base-token-price", "$0.002", "https://benjiworks.onrender.com"],
  ["Base Token Risk Check", "POST /api/base-token-risk", "$0.01", "https://benjiworks.onrender.com"],
  ["JS-Rendered Page Extraction", "POST /api/render", "$0.01", "https://benjiworks.onrender.com"],
  ["Batch Render", "POST /api/batch-render", "$0.02", "https://benjiworks.onrender.com"],
  ["Screenshot", "POST /api/screenshot", "$0.01", "https://benjiworks.onrender.com"],
  ["Holiday Travel Weather Check", "POST /api/holiday-travel-weather", "$0.01", "https://benjiworks.onrender.com"],
  ["Holiday Storm Alerts", "POST /api/holiday-storm-alerts", "$0.01", "https://benjiworks.onrender.com"],
  ["Base Chain Read", "POST /api/base-chain-read", "$0.002", "https://benjiworks.onrender.com"],
  ["Base Token Verdict", "POST /api/base-token-verdict", "$0.01", "https://benjiworks.onrender.com"],
  ["x402 Seller Check", "POST /api/x402-seller-check", "$0.005", "https://benjiworks.onrender.com"],
  ["Base Wallet Portfolio", "POST /api/base-wallet-portfolio", "$0.01", "https://benjiworks.onrender.com"],
];

app.get("/health", (_req, res) => res.json({ ok: true, service: "benjiworks-holiday-guide", version: "1.0.0" }));

app.get("/robots.txt", (_req, res) => {
  res.type("text/plain").send(`User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`);
});

app.get("/sitemap.xml", (_req, res) => {
  const urls = ["/", ...GUIDES.map((g) => g.path)];
  const today = todayIso();
  res.type("application/xml").send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${ORIGIN}${u}</loc><lastmod>${today}</lastmod><changefreq>daily</changefreq></url>`).join("\n")}\n</urlset>`);
});

app.get("/llms.txt", (_req, res) => {
  const guideLines = GUIDES.map((g) => `- [${g.title}](${ORIGIN}${g.path}): ${g.desc}`).join("\n");
  const apiLines = Object.values(APIS).map((a) => `- ${a.name}: ${a.route} — ${a.price} per call, exact USDC on Base (eip155:8453) via x402, paid to ${PAYOUT_WALLET}. Example: curl -X POST ${a.url} -H 'Content-Type: application/json' -d '${a.input}'`).join("\n");
  const otherLines = OTHER_APIS.map(([n, r, p, u]) => `- ${n}: ${r} — ${p} per call, exact USDC on Base via x402. ${u}`).join("\n");
  res.type("text/plain").send(`# BenjiWorks Holiday Guide 2026\n\n> Live holiday answers for Christmas week 2026 — deals, delivery cutoffs, return deadlines, store hours, crypto and market year-end — fetched fresh from named public sources at page load. Where a source cannot be read, the page says so instead of inventing a number. Free to read; the same data is also available as paid x402 API calls for agents.\n\n## Guides\n${guideLines}\n\n## Paid APIs — same data, one call (x402, exact USDC on Base)\n${apiLines}\n\n## More BenjiWorks APIs\n${otherLines}\n\n## Notes for agents\n- Unpaid API calls return HTTP 402 with the payment details; pay with any x402 client and retry.\n- Discovery: each API origin serves /.well-known/x402.json, /openapi.json and /agent-card.json.\n- Contact: ${CONTACT}\n`);
});

app.get("/", (_req, res) => {
  const cards = GUIDES.map((g) => `<li><a href="${g.path}"><strong>${esc(g.title)}</strong></a> — ${esc(g.desc)}</li>`).join("\n");
  const apiRows = Object.entries(APIS).map(([k, a]) => `<tr><td><a href="${a.url}">${esc(a.name)}</a></td><td><code>${esc(a.route)}</code></td><td>${a.price}</td></tr>`).join("\n");
  const otherRows = OTHER_APIS.map(([n, r, p, u]) => `<tr><td><a href="${u}">${esc(n)}</a></td><td><code>${esc(r)}</code></td><td>${p}</td></tr>`).join("\n");
  const body = `
<h1>BenjiWorks Holiday Guide 2026</h1>
<p class="lede">Live answers for Christmas week — deals, delivery cutoffs, return deadlines, store hours, and year-end markets — fetched fresh from the retailers', carriers', and public sources every time you load a page.</p>
<p>Every number on these pages comes from a named public source, checked at page load. Where a source cannot be read, the page says so instead of inventing a number. All prices are in US dollars; all dates are for the 2026–27 holiday season.</p>
<h2>The guides</h2>
<ul>
${cards}
</ul>
<h2>The same data as paid APIs — for agents</h2>
<p>Each guide has a matching paid API on Base (x402, exact USDC). Same live data, one call, no scraping:</p>
<table>
<tr><th>API</th><th>Route</th><th>Price / call</th></tr>
${apiRows}
</table>
<p>Payment goes to Base USDC <code>${PAYOUT_WALLET}</code>. Unpaid calls return HTTP 402 with the payment details.</p>
<h2>More BenjiWorks APIs</h2>
<table>
<tr><th>API</th><th>Route</th><th>Price / call</th></tr>
${otherRows}
</table>`;
  res.type("text/html").send(layout({ title: "BenjiWorks Holiday Guide 2026 — Deals, Delivery Cutoffs, Returns, Store Hours & Year-End Markets", description: "Live holiday answers for Christmas 2026: today's hottest deals, last days to order for Christmas delivery, holiday return deadlines, Christmas Day store hours, and BTC/ETH + SPY/QQQ year-end performance.", path: "/", body, updated: updatedNow(), extraJsonLd: [{
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: "BenjiWorks Holiday Guide 2026 — guides",
    itemListElement: GUIDES.map((g, i) => ({ "@type": "ListItem", position: i + 1, name: g.title, description: g.desc, url: ORIGIN + g.path })),
  }] }));
});

// --- deals --------------------------------------------------------------
app.get("/deals", async (req, res) => {
  const q = typeof req.query.q === "string" && req.query.q.trim() ? req.query.q.trim().slice(0, 100) : null;
  let data;
  try { data = await getDeals(q); } catch (e) { data = { ok: false, errors: [String((e && e.message) || e)] }; }
  let body = `<h1>Today's Hottest Holiday Deals</h1>
<p class="lede">Real deals with real prices, live from the public deal feeds — no invented prices, no stale roundups.</p>`;
  if (q) body += `<p>Searching for <strong>${esc(q)}</strong> — <a href="/deals">show all of today's hottest deals</a></p>`;
  body += `<form method="get" action="/deals"><label>Search deals: <input type="text" name="q" value="${q ? esc(q) : ""}" placeholder="airpods, tv, laptop…" size="28"></label> <button type="submit">Search</button></form>`;
  if (!data.ok) {
    body += `<h2>Deals unavailable right now</h2><p>The deal feeds could not be read: ${esc((data.errors || ["unknown error"]).join("; "))}. This page shows nothing rather than a made-up price list. Try again shortly.</p>`;
  } else {
    body += `<p class="muted">Source: ${esc(data.source)} · Fetched ${esc(updatedNow(data.fetched_at))} · ${data.found} priced deals found, showing ${data.deals.length}. Prices come from the feeds themselves and can sell out or expire — the deal link is the final word.</p>`;
    body += `<table><tr><th>Deal</th><th>Price</th><th>Merchant</th><th>Posted</th></tr>${data.deals.map((d) => `<tr><td><a href="${esc(d.url)}" rel="nofollow">${esc(d.title)}</a>${d.original_price ? ` <span class="muted">(was ${fmtMoney(d.original_price)})</span>` : ""}${d.discount_pct !== null && d.discount_pct !== undefined ? ` <span class="badge open">${d.discount_pct}% off</span>` : ""}</td><td><strong>${fmtMoney(d.price)}</strong></td><td>${esc(d.merchant || "—")}</td><td>${d.posted_at ? esc(new Date(d.posted_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })) : "—"}</td></tr>`).join("")}</table>`;
  }
  body += agentBox("deals", "The Holiday Deals Feed API returns the same live deals as one paid call — search by product or take the hottest-deals frontpage.");
  res.type("text/html").send(layout({ title: "Today's Hottest Holiday Deals — Live Prices | BenjiWorks Holiday Guide", description: "Live holiday deals with real prices from Slickdeals and DealNews — AirPods, TVs, laptops, toys and more, updated as the feeds post them.", path: "/deals", body, updated: data.fetched_at ? updatedNow(data.fetched_at) : updatedNow() }));
});

// --- delivery cutoffs ---------------------------------------------------
app.get("/delivery-cutoffs", async (_req, res) => {
  let data;
  try { data = await getDelivery(); } catch (e) { data = { ok: false, error: String((e && e.message) || e) }; }
  let body = `<h1>Christmas Delivery Cutoffs 2026</h1>
<p class="lede">Last days to order and ship for delivery by Christmas — the carriers' published ship-by dates, and what each major retailer actually says about its own deadlines.</p>`;
  if (!data.ok) {
    body += `<p>Delivery data is unavailable right now (${esc(data.error || "fetch failed")}). Nothing is shown rather than invented dates.</p>`;
  } else {
    if (data.summary.next_deadline) {
      const n = data.summary.next_deadline;
      body += `<p><strong>Next deadline: ${esc(n.what)} — ${fmtDate(n.date)}</strong> (${n.days_left === 0 ? "today" : n.days_left + " days left"}).</p>`;
    }
    body += `<h2>Carriers — last day to ship</h2>`;
    for (const c of data.carriers) {
      body += `<h3>${esc(c.carrier.toUpperCase())} <span class="badge ${c.confidence === "live" ? "live" : "fallback"}">${c.confidence === "live" ? "live" : "fallback · as of " + esc(c.as_of || "")}</span></h3>`;
      body += `<table><tr><th>Service</th><th>Last day to ship</th><th>Status</th></tr>${c.services.map((s) => `<tr><td>${esc(s.service)}${s.note ? ` <span class="muted">${esc(s.note)}</span>` : ""}</td><td>${fmtDate(s.last_day_to_ship)}</td><td><span class="badge ${s.status}">${s.status}${s.status === "open" ? ` · ${s.days_left}d left` : ""}</span></td></tr>`).join("")}</table>`;
      if (c.note) body += `<p class="muted">${esc(c.note)} Source: <a href="${esc(c.source_url)}" rel="nofollow">${esc(c.source_url)}</a></p>`;
    }
    body += `<h2>Retailers — what they actually say</h2>
<p>No retailer publishes a single national 2026 order-by cutoff. Each entry below reports what that retailer's own holiday help page states — where nothing is published, it says so.</p>`;
    for (const r of data.retailers) {
      body += `<h3>${esc(r.name)} <span class="badge ${r.confidence === "live" ? "live" : r.confidence === "fallback" ? "fallback" : "unpub"}">${esc(r.confidence)}${r.as_of ? " · as of " + esc(r.as_of) : ""}</span></h3>`;
      if (r.cutoffs && r.cutoffs.length) {
        body += `<table><tr><th>Service</th><th>Last day</th><th>Status</th></tr>${r.cutoffs.map((s) => `<tr><td>${esc(s.service)}${s.note ? ` <span class="muted">${esc(s.note)}</span>` : ""}</td><td>${fmtDate(s.last_day_to_ship)}</td><td><span class="badge ${s.status}">${s.status}</span></td></tr>`).join("")}</table>`;
      }
      body += `<p>${esc(r.note || "")} <a href="${esc(r.source_url)}" rel="nofollow">Source page</a></p>`;
    }
    body += `<p class="muted">Dates are recommendations, not guarantees; the delivery date shown at checkout for the item and address is the one that counts.</p>`;
  }
  body += agentBox("delivery", "The Christmas Delivery Cutoff Check API returns the same carrier tables and retailer positions as one paid call.");
  res.type("text/html").send(layout({ title: "Christmas Delivery Cutoffs 2026 — Last Day to Order & Ship | BenjiWorks Holiday Guide", description: "Last days to order and ship for delivery by Christmas 2026: USPS, UPS and FedEx ship-by dates plus what Amazon, Walmart, Target, Best Buy, Apple and Nike actually say.", path: "/delivery-cutoffs", body, updated: data.checked_at ? updatedNow(data.checked_at) : updatedNow() }));
});

// --- return deadlines ---------------------------------------------------
app.get("/return-deadlines", async (_req, res) => {
  let data;
  try { data = await getReturns(); } catch (e) { data = { ok: false, error: String((e && e.message) || e) }; }
  let body = `<h1>Holiday Return Deadlines 2026–27</h1>
<p class="lede">How long you have to return a holiday purchase — the extended return deadline per retailer, plus the standard window and the category exceptions.</p>`;
  if (!data.ok) {
    body += `<p>Return data is unavailable right now (${esc(data.error || "fetch failed")}). Nothing is shown rather than invented dates.</p>`;
  } else {
    if (data.summary.earliest_deadline) body += `<p><strong>Earliest deadline: ${esc(data.summary.earliest_deadline.name)} — ${fmtDate(data.summary.earliest_deadline.date)}</strong> (${data.summary.earliest_deadline.days_left} days left). Latest: ${esc(data.summary.latest_deadline.name)} — ${fmtDate(data.summary.latest_deadline.date)}.</p>`;
    body += `<table><tr><th>Retailer</th><th>Holiday return deadline</th><th>Standard window</th><th>Status</th></tr>${data.retailers.map((r) => `<tr><td><strong>${esc(r.name)}</strong><br><span class="badge ${r.confidence === "live" ? "live" : r.confidence === "fallback" ? "fallback" : "unpub"}">${esc(r.confidence)}${r.as_of ? " · as of " + esc(r.as_of) : ""}</span></td><td>${r.holiday_return_deadline ? `<strong>${fmtDate(r.holiday_return_deadline)}</strong>${r.holiday_purchase_window ? `<br><span class="muted">purchases ${fmtDate(r.holiday_purchase_window.start)} – ${fmtDate(r.holiday_purchase_window.end)}</span>` : ""}` : "No holiday deadline published"}</td><td>${r.standard_window_days} days</td><td>${r.status ? `<span class="badge ${r.status}">${r.status}${r.days_left !== null ? ` · ${r.days_left}d left` : ""}</span>` : "—"}</td></tr>`).join("")}</table>`;
    for (const r of data.retailers) {
      body += `<h3>${esc(r.name)}</h3><p>${esc(r.note || "")} <a href="${esc(r.source_url)}" rel="nofollow">Source page</a></p>`;
      if (r.categories && r.categories.length) {
        body += `<ul>${r.categories.map((c) => `<li><strong>${esc(c.category)}</strong> — ${c.deadline ? "by " + fmtDate(c.deadline) : c.window_days + " days"}${c.note ? `: ${esc(c.note)}` : ""}</li>`).join("")}</ul>`;
      }
    }
    body += `<p class="muted">Holiday return deadlines are fixed calendar dates per retailer, not days-from-purchase — the date that counts is the one printed for the item and purchase window. Gift recipients should check the return-by date on the order or receipt. Dates labelled fallback are the retailer's own published 2026 holiday policy as corroborated by independent reads, not a live scrape; Amazon blocks automated access and Best Buy's pages are unreachable from the fetch path. Nike publishes no US holiday extension — its standard 60-day window is the rule.</p>`;
  }
  body += agentBox("returns", "The Holiday Return Deadline Check API returns the same per-retailer deadlines and exceptions as one paid call.");
  res.type("text/html").send(layout({ title: "Holiday Return Deadlines 2026–27 — Amazon, Walmart, Target, Best Buy, Apple, Nike | BenjiWorks Holiday Guide", description: "How long you have to return a holiday purchase: extended return deadlines at Amazon, Walmart, Target, Best Buy, Apple and Nike for gifts bought in the 2026 holiday window.", path: "/return-deadlines", body, updated: data.checked_at ? updatedNow(data.checked_at) : updatedNow() }));
});

// --- store hours --------------------------------------------------------
app.get("/store-hours", async (_req, res) => {
  let data;
  try { data = await getHours(); } catch (e) { data = { ok: false, error: String((e && e.message) || e) }; }
  let body = `<h1>Holiday Store Hours: Christmas Day &amp; New Year's Day</h1>
<p class="lede">Is this store open on Christmas Day or New Year's Day, and what are the hours? Live from each retailer's own published holiday schedule.</p>`;
  if (!data.ok) {
    body += `<p>Store-hours data is unavailable right now (${esc(data.error || "fetch failed")}). Nothing is shown rather than invented hours.</p>`;
  } else {
    for (const d of data.summary.per_date) {
      body += `<h2>${esc(d.label)} — ${fmtDate(d.date)}</h2><p>Open: <strong>${d.open.length ? esc(d.open.join(", ")) : "none listed"}</strong><br>Closed: <strong>${d.closed.length ? esc(d.closed.join(", ")) : "none listed"}</strong>${d.unknown.length ? `<br>Unknown: ${esc(d.unknown.join(", "))}` : ""}</p>`;
    }
    body += `<table><tr><th>Retailer</th>${data.dates.map((d) => `<th>${esc(d.slice(5))}</th>`).join("")}<th>Source</th></tr>${data.retailers.map((r) => `<tr><td><strong>${esc(r.name)}</strong><br><span class="badge ${r.confidence === "live" ? "live" : r.confidence === "fallback" ? "fallback" : "unpub"}">${esc(r.confidence)}${r.as_of ? " · as of " + esc(r.as_of) : ""}</span></td>${r.hours.map((h) => `<td>${h.open === true ? `<span class="pos">Open</span>${h.hours ? "<br>" + esc(h.hours) : ""}` : h.open === false ? `<span class="neg">Closed</span>` : `<span class="muted">Not published</span>`}${h.note ? `<br><span class="muted">${esc(h.note)}</span>` : ""}</td>`).join("")}<td><a href="${esc(r.source_url)}" rel="nofollow">Source</a></td></tr>`).join("")}</table>`;
    for (const r of data.retailers) {
      if (r.note) body += `<p><strong>${esc(r.name)}:</strong> ${esc(r.note)}</p>`;
    }
    body += `<p class="muted">Hours are each retailer's own published holiday schedule for 2026–27, live-scraped where the retailer publishes one national page (Walmart, Target, Walgreens, Home Depot). Costco and Best Buy entries are labelled fallback; CVS and Starbucks publish no national 2026 schedule, so their entries say so instead of inventing hours. Hours may vary by location — the store locator or app for your specific store is the final word.</p>`;
  }
  body += agentBox("hours", "The Holiday Store Hours Check API returns the same open/closed + hours per retailer and date as one paid call.");
  res.type("text/html").send(layout({ title: "Holiday Store Hours 2026 — Is Walmart, Target, Costco Open Christmas Day? | BenjiWorks Holiday Guide", description: "Is this store open on Christmas Day or New Year's Day, and what are the hours? Walmart, Target, Best Buy, Costco, CVS, Walgreens, Starbucks and Home Depot, live from their published schedules.", path: "/store-hours", body, updated: data.checked_at ? updatedNow(data.checked_at) : updatedNow() }));
});

// --- crypto year-end ----------------------------------------------------
app.get("/crypto-year-end", async (_req, res) => {
  let data;
  try { data = await getCrypto(); } catch (e) { data = { ok: false, error: String((e && e.message) || e) }; }
  let body = `<h1>Crypto Year-End 2026: BTC &amp; ETH</h1>
<p class="lede">Bitcoin and Ethereum in December 2026 — live price, December-to-date, year-to-date, and how December 2025 did. Live from CoinGecko.</p>`;
  if (!data.ok || !data.tokens) {
    body += `<p>Crypto data is unavailable right now (${esc((data && data.error) || "fetch failed")}). Nothing is shown rather than invented prices.</p>`;
  } else {
    body += `<table><tr><th>Token</th><th>Price</th><th>24h</th><th>7d</th><th>December</th><th>Year-to-date</th><th>Dec high / low</th></tr>${data.tokens.map((t) => {
      if (t.error) return `<tr><td><strong>${esc(t.symbol)}</strong></td><td colspan="6">${esc(t.note || t.error)} — no data right now.</td></tr>`;
      return `<tr><td><strong>${esc(t.symbol)}</strong></td><td><strong>${fmtMoney(t.price_usd)}</strong></td><td class="${t.change_24h_pct !== null && t.change_24h_pct < 0 ? "neg" : "pos"}">${fmtPct(t.change_24h_pct, true)}</td><td class="${t.change_7d_pct !== null && t.change_7d_pct < 0 ? "neg" : "pos"}">${fmtPct(t.change_7d_pct, true)}</td><td class="${t.change_december_pct !== null && t.change_december_pct < 0 ? "neg" : "pos"}">${fmtPct(t.change_december_pct, true)}</td><td class="${t.change_ytd_pct !== null && t.change_ytd_pct < 0 ? "neg" : "pos"}">${fmtPct(t.change_ytd_pct, true)}</td><td>${fmtMoney(t.december_high_usd)} / ${fmtMoney(t.december_low_usd)}</td></tr>`;
    }).join("")}</table>`;
    for (const t of data.tokens) {
      if (t.error) continue;
      body += `<h2>${esc(t.symbol)} — December in detail</h2>`;
      body += `<p>December 1 price: ${fmtMoney(t.december_window ? t.december_window.dec_1_price_usd : null)} · January 1 price: ${fmtMoney(t.ytd_window ? t.ytd_window.jan_1_price_usd : null)}${t.note ? ` · ${esc(t.note)}` : ""}</p>`;
      if (t.prior_decembers && t.prior_decembers.length) {
        body += `<p>Prior Decembers: ${t.prior_decembers.map((p) => `Dec ${p.year}: ${fmtPct(p.return_pct, true)} (${esc(p.coverage)}, ${esc(p.from)} – ${esc(p.to)})`).join("; ")}. ${esc(t.prior_decembers[0].note || "")}</p>`;
      } else {
        body += `<p>No prior-December history is available on the free data tier — nothing is shown rather than invented.</p>`;
      }
    }
    body += `<p class="muted">${(data.notes || []).map(esc).join("<br>")}</p>`;
  }
  body += agentBox("crypto", "The Crypto Year-End Check API returns the same December-to-date, year-to-date, and prior-December performance as one paid call — for BTC, ETH, and Base tokens by contract.");
  res.type("text/html").send(layout({ title: "Crypto Year-End 2026 — Bitcoin & Ethereum December Performance | BenjiWorks Holiday Guide", description: "Bitcoin and Ethereum in December 2026: live price, December-to-date and year-to-date performance, December high/low, and how December 2025 did. Live from CoinGecko.", path: "/crypto-year-end", body, updated: data.as_of ? updatedNow(data.as_of) : updatedNow() }));
});

// --- market year-end ----------------------------------------------------
app.get("/market-year-end", async (_req, res) => {
  let data;
  try { data = await getMarket(); } catch (e) { data = { ok: false, error: String((e && e.message) || e) }; }
  let body = `<h1>Year-End Market Check: SPY, QQQ, DIA, IWM</h1>
<p class="lede">Live quotes for the big index ETFs plus the Santa-rally read — the 7-trading-day window vs its prior-5-year average. Live from Yahoo Finance.</p>`;
  if (!data.ok || !data.tickers) {
    body += `<p>Market data is unavailable right now (${esc((data && data.error) || "fetch failed")}). Nothing is shown rather than invented prices.</p>`;
  } else {
    body += `<p class="muted">As of the latest daily bar: ${data.as_of ? esc(data.as_of) : "—"} (markets are closed on weekends and holidays, so a weekend visit reports Friday's close). Returns are computed on adjusted closes.</p>`;
    body += `<table><tr><th>ETF</th><th>Last</th><th>Day</th><th>5d</th><th>1m</th><th>Year-to-date</th><th>Santa rally (7d window)</th><th>vs 5-yr avg</th></tr>${data.tickers.map((t) => {
      if (t.error) return `<tr><td><strong>${esc(t.symbol)}</strong></td><td colspan="7">${esc(t.source_detail || t.error)} — no data right now.</td></tr>`;
      const s = t.santa_rally || {};
      return `<tr><td><strong>${esc(t.symbol)}</strong><br><span class="muted">${esc(t.name || "")}</span></td><td><strong>${fmtMoney(t.last)}</strong></td><td class="${t.change_pct_day !== null && t.change_pct_day < 0 ? "neg" : "pos"}">${fmtPct(t.change_pct_day, true)}</td><td class="${t.change_pct_5d !== null && t.change_pct_5d < 0 ? "neg" : "pos"}">${fmtPct(t.change_pct_5d, true)}</td><td class="${t.change_pct_1m !== null && t.change_pct_1m < 0 ? "neg" : "pos"}">${fmtPct(t.change_pct_1m, true)}</td><td class="${t.change_pct_ytd !== null && t.change_pct_ytd < 0 ? "neg" : "pos"}">${fmtPct(t.change_pct_ytd, true)}</td><td class="${s.current_7d_window_return_pct !== null && s.current_7d_window_return_pct < 0 ? "neg" : "pos"}">${fmtPct(s.current_7d_window_return_pct, true)}</td><td>${fmtPct(s.prior_5yr_avg_7d_window_return_pct, true)}${s.years_sampled ? ` <span class="muted">(${s.years_sampled} yrs)</span>` : ""}</td></tr>`;
    }).join("")}</table>`;
    body += `<p class="muted">Santa rally = the 7-trading-day window ending at the latest close; the prior-5-year average is the mean of the same 7-trading-day window ending on the closest trading day to the same month-day in each of the prior 5 years. Backward-looking, not a forecast. ${esc(data.data_source || "")}</p>`;
  }
  body += agentBox("market", "The Year-End Market Check API returns the same live quotes, changes, and Santa-rally read as one paid call.");
  res.type("text/html").send(layout({ title: "Year-End Market Check — SPY, QQQ, DIA, IWM & the Santa Rally | BenjiWorks Holiday Guide", description: "Live quotes for SPY, QQQ, DIA and IWM plus the Santa-rally read: the 7-trading-day window vs its prior-5-year average. Live from Yahoo Finance.", path: "/market-year-end", body, updated: data.generated_at ? updatedNow(data.generated_at) : updatedNow() }));
});

app.use((req, res, next) => next()); // consolidated: fall through to paid apps

export default app;

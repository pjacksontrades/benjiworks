// BenjiWorks Holiday Guide — free SEO/landing site data layer.
// Fetches the SAME live data as the paid BenjiWorks holiday APIs, from
// the SAME keyless public sources, at request time — and never calls the
// paid x402 endpoints (there is no free tier). Where a source fails, the
// page says so honestly (stale timestamp / unavailable), never invented
// numbers. Patterns reused from the service engines (Dec 6, 2026):
// holidayDeals.mjs, christmasDelivery.mjs, returnDeadline.mjs,
// holidayHours.mjs, cryptoYearEnd.mjs, yearEndMarket.mjs — same URLs,
// same regexes, same labelled fallbacks, trimmed to the fixed page
// inputs so this file stays small. No API keys anywhere.

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const FETCH_TIMEOUT_MS = 7000; // 7s, not 10s: Vercel Hobby serverless
// functions cap at 10s, and a page fetching 6-8 sources in parallel
// must finish inside that budget even when one source hangs.
const FALLBACK_AS_OF = "2026-12-06";

// --- shared helpers -----------------------------------------------------
async function fetchText(url, accept) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { "User-Agent": UA, Accept: accept || "text/html,application/xhtml+xml" } });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } catch (e) {
    return { ok: false, status: 0, text: "", error: e && e.name === "AbortError" ? "timeout" : String((e && e.message) || e) };
  } finally {
    clearTimeout(t);
  }
}
async function fetchJson(url, headers) {
  const r = await fetchText(url, "application/json");
  if (!r.ok) return { ok: false, status: r.status, data: null, error: r.error };
  try { return { ok: true, status: r.status, data: JSON.parse(r.text) }; }
  catch { return { ok: false, status: r.status, data: null, error: "bad json" }; }
}
function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&rsquo;|&lsquo;/g, "'").replace(/&ndash;/g, "–").replace(/&mdash;/g, "—");
}
function stripHtml(html) {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  ).replace(/\s+/g, " ").replace(/\s+([.,;:!?])/g, "$1").trim();
}
function cleanText(s) {
  return decodeEntities(s || "").replace(/<!\[CDATA\[/g, "").replace(/\]\]>/g, "").replace(/\s+/g, " ").trim();
}
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
function pad2(n) { return String(n).padStart(2, "0"); }
function parseMonthDay(text, year) {
  const m = text.match(/(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})/i);
  if (!m) return null;
  const month = MONTHS[m[1].toLowerCase().replace(".", "")];
  if (!month) return null;
  return `${year}-${pad2(month)}-${pad2(Number(m[2]))}`;
}
function todayIso() { return new Date().toISOString().slice(0, 10); }
function daysLeft(iso, today) {
  return Math.round((Date.parse(iso + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400000);
}
function fmtDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso + "T00:00:00Z");
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
function fmtMoney(n, digits) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: digits === undefined ? 2 : digits, maximumFractionDigits: digits === undefined ? 2 : digits });
}
function fmtPct(n, signed) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const v = Math.round(n * 100) / 100;
  return (signed && v > 0 ? "+" : "") + v.toFixed(2) + "%";
}
export function esc(s) {
  return String(s === null || s === undefined ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// --- 5-minute in-memory cache (warm Vercel instances reuse it) --------
const CACHE = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;
async function cached(key, fn) {
  const hit = CACHE.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
  const data = await fn();
  CACHE.set(key, { at: Date.now(), data });
  return data;
}

// --- deals (Slickdeals RSS search + DealNews hotness RSS) ---------------
const SLICKDEALS_SEARCH_URL = (q) => `https://slickdeals.net/newsearch.php?firstonly=1&q=${encodeURIComponent(q)}&rss=1`;
const DEALNEWS_HOTNESS_URL = "https://www.dealnews.com/?rss=1&sort=hotness";
function parseDealTitle(title, slug) {
  let merchant = null;
  let m = title.match(/\s@\s*([A-Za-z][\w&.'-]*)/);
  if (m) merchant = m[1];
  if (!merchant) { m = title.match(/\s+at\s+([A-Z][\w&.'-]*(?:\s+[A-Z][\w&.'-]*)?)\s*$/); if (m) merchant = m[1].trim(); }
  if (!merchant) { m = title.match(/\b[Ff]rom\s+([A-Z][\w&.'-]*)/); if (m) merchant = m[1]; }
  if (!merchant && slug) merchant = slug.charAt(0).toUpperCase() + slug.slice(1);
  let price = null;
  for (const a of title.matchAll(/\$([\d,]+(?:\.\d{1,2})?)/g)) {
    const before = title.slice(Math.max(0, a.index - 14), a.index).toLowerCase();
    if (/(save|off|discount|up to)\s*$/.test(before)) continue;
    price = parseFloat(a[1].replace(/,/g, ""));
    break;
  }
  let originalPrice = null;
  const om = title.match(/(?:was|orig(?:inal)?|reg(?:ular)?|list|msrp)\.?\s*\$([\d,]+(?:\.\d{1,2})?)/i);
  if (om) originalPrice = parseFloat(om[1].replace(/,/g, ""));
  let discountPct = null;
  if (originalPrice !== null && price !== null && originalPrice > price) {
    discountPct = Math.round((1 - price / originalPrice) * 100);
    if (discountPct < 0) discountPct = 0;
    if (discountPct > 99) discountPct = 99;
  }
  return { price, merchant, originalPrice, discountPct };
}
function parseSlickdeals(xml) {
  const deals = [];
  for (const block of xml.match(/<item>([\s\S]*?)<\/item>/g) || []) {
    const title = cleanText((block.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "");
    const link = cleanText((block.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || "");
    const pubDate = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || "";
    const slug = (block.match(/data-store-slug="([^"]+)"/) || [])[1] || null;
    if (!title || !link) continue;
    const p = parseDealTitle(title, slug);
    if (p.price === null) continue;
    deals.push({ title, price: p.price, original_price: p.originalPrice, discount_pct: p.discountPct, merchant: p.merchant, url: link, posted_at: pubDate ? new Date(pubDate).toISOString() : null });
  }
  return deals;
}
function parseDealNews(xml) {
  const deals = [];
  for (const block of xml.match(/<item>([\s\S]*?)<\/item>/g) || []) {
    const title = cleanText((block.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "");
    const link = cleanText((block.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || "");
    const pubDate = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || "";
    const retailer = cleanText((block.match(/<dealnews:retailer>([\s\S]*?)<\/dealnews:retailer>/) || [])[1] || "");
    const priceTag = (block.match(/<dealnews:price[^>]*>([\d.]+)<\/dealnews:price>/) || [])[1] || "";
    if (!title || !link) continue;
    const price = priceTag ? parseFloat(priceTag) : null;
    if (price === null || Number.isNaN(price)) continue;
    const p = parseDealTitle(title, null);
    deals.push({ title, price, original_price: p.originalPrice, discount_pct: p.discountPct, merchant: retailer || p.merchant, url: link, posted_at: pubDate ? new Date(pubDate).toISOString() : null });
  }
  return deals;
}
function dedupe(deals) {
  const seen = new Set();
  return deals.filter((d) => { const k = `${d.title.toLowerCase()}|${d.price}`; if (seen.has(k)) return false; seen.add(k); return true; });
}
export async function getDeals(query) {
  return cached("deals:" + (query || ""), async () => {
    const fetchedAt = new Date().toISOString();
    let source = null, sourceUrl = null, deals = [];
    const errors = [];
    if (query) {
      const r1 = await fetchText(SLICKDEALS_SEARCH_URL(query), "application/rss+xml,application/xml,text/xml,*/*");
      if (r1.ok) {
        const parsed = dedupe(parseSlickdeals(r1.text));
        if (parsed.length) { source = "Slickdeals community deal search"; sourceUrl = SLICKDEALS_SEARCH_URL(query); deals = parsed; }
        else errors.push("Slickdeals search returned no priced deals");
      } else errors.push(`Slickdeals search fetch failed (HTTP ${r1.status || "connection failed"})`);
      if (!source) {
        const r2 = await fetchText(DEALNEWS_HOTNESS_URL, "application/rss+xml,application/xml,text/xml,*/*");
        if (r2.ok) {
          const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
          const filtered = dedupe(parseDealNews(r2.text)).filter((d) => tokens.every((t) => d.title.toLowerCase().includes(t)));
          if (filtered.length) { source = "DealNews hottest deals (filtered to your search)"; sourceUrl = DEALNEWS_HOTNESS_URL; deals = filtered; }
          else errors.push("DealNews had no deals matching the search");
        } else errors.push(`DealNews fetch failed (HTTP ${r2.status || "connection failed"})`);
      }
    } else {
      const r1 = await fetchText(DEALNEWS_HOTNESS_URL, "application/rss+xml,application/xml,text/xml,*/*");
      if (r1.ok) {
        const parsed = dedupe(parseDealNews(r1.text));
        if (parsed.length) { source = "DealNews hottest deals"; sourceUrl = DEALNEWS_HOTNESS_URL; deals = parsed; }
        else errors.push("DealNews frontpage returned no priced deals");
      } else errors.push(`DealNews fetch failed (HTTP ${r1.status || "connection failed"})`);
      if (!source) {
        const r2 = await fetchText(SLICKDEALS_SEARCH_URL("christmas"), "application/rss+xml,application/xml,text/xml,*/*");
        if (r2.ok) {
          const parsed = dedupe(parseSlickdeals(r2.text));
          if (parsed.length) { source = "Slickdeals Christmas deals"; sourceUrl = SLICKDEALS_SEARCH_URL("christmas"); deals = parsed; }
          else errors.push("Slickdeals Christmas search returned no priced deals");
        } else errors.push(`Slickdeals fetch failed (HTTP ${r2.status || "connection failed"})`);
      }
    }
    return { ok: !!source, query: query || null, source, source_url: sourceUrl, fetched_at: fetchedAt, deals: deals.slice(0, 20), found: deals.length, errors };
  });
}

// --- delivery cutoffs (USPS live + UPS/FedEx labelled fallback + retailer notes) ---
const CARRIER_FALLBACK = {
  usps: [
    { service: "USPS Ground Advantage", last_day_to_ship: "2026-12-17" },
    { service: "First-Class Mail", last_day_to_ship: "2026-12-17" },
    { service: "Priority Mail", last_day_to_ship: "2026-12-18" },
    { service: "Priority Mail Express", last_day_to_ship: "2026-12-19" },
  ],
  ups: [
    { service: "UPS 3 Day Select", last_day_to_ship: "2026-12-21" },
    { service: "UPS 2nd Day Air", last_day_to_ship: "2026-12-22" },
    { service: "UPS Next Day Air", last_day_to_ship: "2026-12-23" },
  ],
  fedex: [
    { service: "FedEx Ground Economy", last_day_to_ship: "2026-12-15" },
    { service: "FedEx Ground / Home Delivery", last_day_to_ship: "2026-12-17", note: "5-day transit; 1-day lanes run to Dec 23" },
    { service: "FedEx Express Saver", last_day_to_ship: "2026-12-21" },
    { service: "FedEx 2Day", last_day_to_ship: "2026-12-22" },
    { service: "FedEx Overnight (First / Priority / Standard)", last_day_to_ship: "2026-12-23" },
    { service: "FedEx SameDay", last_day_to_ship: "2026-12-24" },
  ],
};
const CARRIER_URLS = {
  usps: "https://www.usps.com/holiday/holiday-shipping-dates.htm",
  ups: "https://www.ups.com/us/en/support/shipping-support/holiday-schedule.page",
  fedex: "https://www.fedex.com/content/dam/fedex/us-united-states/services/2026_Peak_Last_Day_to_ship.pdf",
};
function parseUsps(html, year) {
  const tableMatch = html.match(/<table[^>]*summary="[^"]*Contiguous U\.S\.[^"]*"[^>]*>([\s\S]*?)<\/table>/i);
  if (!tableMatch) return null;
  const rows = [];
  const re = /<th[^>]*scope="row"[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>\s*<p>([^<]+)<\/p>/gi;
  let m;
  while ((m = re.exec(tableMatch[1])) !== null) {
    const service = stripHtml(m[1]).trim();
    const date = parseMonthDay(m[2], year);
    if (service && date) rows.push({ service, last_day_to_ship: date });
  }
  return rows.length >= 3 ? rows : null;
}
function withStatus(services, today) {
  return services.map((s) => {
    const dl = daysLeft(s.last_day_to_ship, today);
    return { ...s, status: dl < 0 ? "passed" : dl === 0 ? "today" : "open", days_left: dl };
  });
}
async function checkCarrier(key, year, today) {
  const url = CARRIER_URLS[key];
  const fetchedAt = new Date().toISOString();
  let services = null, confidence = "fallback", note = "";
  try {
    const r = await fetchText(url);
    if (r.ok && key === "usps") {
      services = parseUsps(r.text, year);
      if (services) confidence = "live";
    }
  } catch { /* fall through to fallback */ }
  if (!services) {
    services = CARRIER_FALLBACK[key].map((s) => ({ ...s }));
    note = key === "ups"
      ? "UPS denies automated fetch of its holiday schedule page, so these are UPS's published 2026 Year-End Holiday Schedule dates as corroborated by independent reads, not a live scrape."
      : key === "fedex"
        ? "FedEx publishes its 2026 holiday table as a PDF, which is not parsed here, so these are FedEx's published 2026 Peak Last-Day-to-Ship dates as corroborated by independent reads, not a live scrape."
        : "Live USPS page could not be parsed, so these are USPS's published 2026 holiday dates as corroborated by independent reads, not a live scrape.";
  } else if (key === "usps") {
    note = "Recommended dates for delivery before Dec 25, contiguous US (lower 48 states).";
  }
  const out = { carrier: key, source_url: url, fetched_at: fetchedAt, confidence, services: withStatus(services, today) };
  if (confidence === "fallback") out.as_of = FALLBACK_AS_OF;
  if (note) out.note = note;
  return out;
}
const DELIVERY_RETAILER_URLS = {
  amazon: "https://www.amazon.com/gp/help/customer/display.html?nodeId=201074290",
  walmart: "https://corporate.walmart.com/askwalmart/when-should-i-order-from-walmart-for-delivery-before-christmas-2026",
  target: "https://corporate.target.com/press/fact-sheet/2026/11/holiday-shopping-information",
  bestbuy: "https://www.bestbuy.com/site/help-topics/best-buy-holiday-faqs/pcmcat748300621076.c?id=pcmcat748300621076",
  apple: "https://www.apple.com/shop/help/shipping_delivery",
  nike: "https://www.nike.com/help/a/holiday-shipping",
};
const DELIVERY_RETAILER_NAMES = { amazon: "Amazon", walmart: "Walmart", target: "Target", bestbuy: "Best Buy", apple: "Apple", nike: "Nike" };
const BESTBUY_DELIVERY_FALLBACK = [
  { service: "Standard shipping", last_day_to_ship: "2026-12-17", note: "2025 pattern, unconfirmed for 2026" },
  { service: "Next-day delivery", last_day_to_ship: "2026-12-23", note: "order by 10:30 a.m. CT; 2025 pattern, unconfirmed for 2026" },
  { service: "Same-day delivery", last_day_to_ship: "2026-12-24", note: "order by noon local; 2025 pattern, unconfirmed for 2026" },
  { service: "Store / curbside pickup", last_day_to_ship: "2026-12-24", note: "order by 5 p.m. local, pick up by 7 p.m.; 2025 pattern, unconfirmed for 2026" },
];
async function checkDeliveryRetailer(key, year, today) {
  const url = DELIVERY_RETAILER_URLS[key];
  const fetchedAt = new Date().toISOString();
  const base = { retailer: key, name: DELIVERY_RETAILER_NAMES[key], source_url: url, fetched_at: fetchedAt, confidence: "live", cutoffs: null };
  const r = await fetchText(url);
  if (!r.ok) {
    if (key === "bestbuy") {
      return { ...base, confidence: "fallback", as_of: FALLBACK_AS_OF, cutoffs: withStatus(BESTBUY_DELIVERY_FALLBACK, today),
        note: "Best Buy's holiday FAQ could not be fetched, so these are Best Buy's 2025-pattern times as reported Dec 4, 2026 — not a confirmed 2026 publication. Verify the delivery date at checkout." };
    }
    return { ...base, confidence: "unreachable", cutoffs: null,
      note: `Could not fetch ${DELIVERY_RETAILER_NAMES[key]}'s holiday help page (HTTP ${r.status || "connection failed"}); no cutoff data available from this source.` };
  }
  const text = stripHtml(r.text);
  if (key === "amazon") {
    if (/access restricted|unauthorized AI agent/i.test(text)) {
      return { ...base, cutoffs: null, note: "Amazon blocks automated access to its help pages and has published no national 2026 order-by cutoff since 2019; the date that counts is the delivery date shown per item at checkout (items are marked 'Arrives before Christmas')." };
    }
  }
  if (key === "walmart") {
    const noGuarantee = /Walmart does not guarantee delivery by [^.]+/i.exec(text);
    const depends = /Delivery dates depend on the item[^.]+/i.exec(text);
    const parts = [depends ? depends[0] : null, noGuarantee ? noGuarantee[0] : null].filter(Boolean).map((p) => (p.endsWith(".") ? p : p + "."));
    return { ...base, cutoffs: null, note: parts.join(" ") || "Walmart publishes no 2026 order-by cutoff; check the estimated delivery date at checkout." };
  }
  if (key === "target") {
    return { ...base, cutoffs: null, note: "Christmas Eve (Dec. 24): all stores close by 8 p.m. local time. Christmas Day (Dec. 25): all stores closed. Target publishes no 2026 order-by cutoff; pickup and delivery times are shown per item on Target.com or in the app." };
  }
  if (key === "apple") {
    return { ...base, cutoffs: null, note: "Apple publishes no 2026 holiday order-by cutoff; delivery options and timeframes are shown at checkout." };
  }
  if (key === "nike") {
    return { ...base, cutoffs: null, note: "Nike's US holiday-shipping help article states no parseable 2026 cutoff; Nike shows the estimated delivery date at checkout." };
  }
  if (key === "bestbuy") {
    return { ...base, confidence: "fallback", as_of: FALLBACK_AS_OF, cutoffs: withStatus(BESTBUY_DELIVERY_FALLBACK, today),
      note: "Best Buy's holiday FAQ loaded but states no parseable 2026 cutoff, so these are Best Buy's 2025-pattern times as reported Dec 4, 2026 — not a confirmed 2026 publication. Verify the delivery date at checkout." };
  }
  return { ...base, cutoffs: null, note: "No parseable 2026 cutoff on this retailer's holiday help page." };
}
export async function getDelivery() {
  return cached("delivery", async () => {
    const today = todayIso();
    const year = 2026;
    const [carriers, retailers] = await Promise.all([
      Promise.all(["usps", "ups", "fedex"].map((k) => checkCarrier(k, year, today))),
      Promise.all(["amazon", "walmart", "target", "bestbuy", "apple", "nike"].map((k) => checkDeliveryRetailer(k, year, today))),
    ]);
    const allServices = carriers.flatMap((c) => c.services.map((s) => ({ ...s, carrier: c.carrier })));
    const open = allServices.filter((s) => s.status === "open");
    const next = open.slice().sort((a, b) => a.last_day_to_ship.localeCompare(b.last_day_to_ship))[0] || null;
    return {
      ok: true, deliver_by: "2026-12-24", checked_at: new Date().toISOString(),
      carriers, retailers,
      summary: {
        next_deadline: next ? { what: `${next.carrier.toUpperCase()} ${next.service}`, date: next.last_day_to_ship, days_left: next.days_left } : null,
        open: open.length,
        passed: allServices.filter((s) => s.status === "passed").length,
      },
    };
  });
}

// --- return deadlines (live Apple/Walmart/Target + labelled fallbacks) ---
const RETURN_URLS = {
  amazon: "https://www.amazon.com/gp/help/customer/display.html?nodeId=GKMQC26VQQMM8XSW",
  walmart: "https://corporate.walmart.com/askwalmart/what-is-walmarts-holiday-return-policy",
  target: "https://corporate.target.com/press/fact-sheet/2026/11/holiday-shopping-information",
  bestbuy: "https://www.bestbuy.com/site/help-topics/best-buy-holiday-faqs/pcmcat748300621076.c?id=pcmcat748300621076",
  apple: "https://www.apple.com/shop/help/returns_refund",
  nike: "https://www.nike.com/help/a/returns",
};
const RETURN_NAMES = { amazon: "Amazon", walmart: "Walmart", target: "Target", bestbuy: "Best Buy", apple: "Apple", nike: "Nike" };
const STANDARD_WINDOW_DAYS = { amazon: 30, walmart: 90, target: 90, bestbuy: 15, apple: 14, nike: 60 };
const RETURN_FALLBACKS = {
  amazon: {
    holiday_purchase_window: { start: "2026-11-01", end: "2026-12-31" },
    holiday_return_deadline: "2027-01-31",
    categories: [{ category: "Apple-brand products", deadline: "2027-01-15", note: "Apple-brand products bought in the holiday window must be returned by Jan 15, 2027." }],
    note: "Amazon blocks automated access to its help pages, so these are Amazon's announced 2026 holiday return dates as corroborated by independent reads (Amazon's seller announcement of Oct 16, 2026; TheStreet; BoxTrack), not a live scrape. Check the return-by date on the order itself — it is the one that counts.",
  },
  bestbuy: {
    holiday_purchase_window: { start: "2026-10-30", end: "2026-12-31" },
    holiday_return_deadline: "2027-01-15",
    categories: [
      { category: "My Best Buy Plus / Total members (purchases Oct 30 – Dec 3, 2026)", deadline: "2027-01-31", note: "Members get until Jan 31, 2027 on purchases made Oct 30 – Dec 3, 2026." },
      { category: "My Best Buy Plus / Total members (purchases Dec 4, 2026 or later)", window_days: 60, note: "Members get 60 days from purchase for purchases on or after Dec 4, 2026." },
      { category: "Activatable devices", window_days: 14, note: "Activatable devices keep 14 days (Verizon devices 30 days) and are excluded from the extension." },
    ],
    note: "Best Buy's holiday FAQ could not be fetched, so these are Best Buy's published 2026 holiday return dates (holiday FAQ, effective Nov 29, 2026) as corroborated by independent reads, not a live scrape. Verify the return-by date on the receipt or order.",
  },
  nike: {
    holiday_purchase_window: null, holiday_return_deadline: null, categories: null,
    note: "Nike publishes no US holiday return extension for 2026 — the standard 60-day window (from online delivery or store purchase) already covers holiday gifts, so there is no separate holiday deadline to report. A gift bought in a Nike store on Black Friday, Nov 27, 2026, can go back until Jan 26, 2027 under the standard 60 days.",
  },
};
function isoDate3(monthName, day, year) {
  const m = MONTHS[monthName.toLowerCase().replace(".", "").slice(0, 3)];
  if (!m) return null;
  return `${year}-${pad2(m)}-${pad2(Number(day))}`;
}
function retStatus(deadline, today) {
  if (!deadline) return { status: null, days_left: null };
  const dl = daysLeft(deadline, today);
  return { status: dl < 0 ? "passed" : dl === 0 ? "today" : "open", days_left: dl };
}
async function checkReturnRetailer(key, today) {
  const url = RETURN_URLS[key];
  const fetchedAt = new Date().toISOString();
  const base = { retailer: key, name: RETURN_NAMES[key], source_url: url, fetched_at: fetchedAt, confidence: "live",
    holiday_purchase_window: null, holiday_return_deadline: null, standard_window_days: STANDARD_WINDOW_DAYS[key], categories: null, note: "" };
  const r = await fetchText(url);
  if (!r.ok) {
    const fb = RETURN_FALLBACKS[key];
    if (fb) return { ...base, confidence: "fallback", as_of: FALLBACK_AS_OF, holiday_purchase_window: fb.holiday_purchase_window, holiday_return_deadline: fb.holiday_return_deadline, categories: fb.categories, note: fb.note, ...retStatus(fb.holiday_return_deadline, today) };
    return { ...base, confidence: "unreachable", note: `Could not fetch ${RETURN_NAMES[key]}'s returns help page (HTTP ${r.status || "connection failed"}); no return-deadline data available from this source.` };
  }
  const text = stripHtml(r.text);
  if (key === "amazon") {
    if (/access restricted|unauthorized AI agent/i.test(text)) {
      const fb = RETURN_FALLBACKS.amazon;
      return { ...base, confidence: "fallback", as_of: FALLBACK_AS_OF, holiday_purchase_window: fb.holiday_purchase_window, holiday_return_deadline: fb.holiday_return_deadline, categories: fb.categories, note: fb.note, ...retStatus(fb.holiday_return_deadline, today) };
    }
    return { ...base, note: "Amazon's returns help page loaded but states no parseable 2026 holiday return deadline; check the return-by date on the order itself." };
  }
  if (key === "walmart") {
    const m = text.match(/from (October) (\d{1,2}), (\d{4}) through (December) (\d{1,2}), (\d{4}) qualify for an extended holiday return period through (January) (\d{1,2}), (\d{4})/i);
    if (m) {
      const deadline = isoDate3(m[7], m[8], m[9]);
      return { ...base, holiday_purchase_window: { start: isoDate3(m[1], m[2], m[3]), end: isoDate3(m[4], m[5], m[6]) }, holiday_return_deadline: deadline,
        note: "Most eligible items bought in the holiday window qualify for the extended return period; some exceptions apply (wireless phones, protection plans, major appliances, Dyson products, food and beverages, select seasonal and luxury goods) and Marketplace seller participation may vary.",
        ...retStatus(deadline, today) };
    }
    return { ...base, note: "Walmart's holiday return page loaded but states no parseable 2026 holiday return deadline." };
  }
  if (key === "target") {
    const win = text.match(/purchases made between Nov\. 1 and Dec\. 24, 2026/i);
    const elec = text.match(/Electronics & Entertainment items \(excluding Apple and Beats \): You'll have 30 days from Dec\. 26 to make a return\. Items must be returned by Jan\. 24, 2027/i);
    const apple = text.match(/Apple & Beats products and mobile phones \(unlocked or pre-paid\): You'll have 14 days from Dec\. 26 to make a return\. Items must be returned by Jan\. 8, 2027/i);
    if (win && (elec || apple)) {
      return { ...base, holiday_purchase_window: { start: "2026-11-01", end: "2026-12-24" }, holiday_return_deadline: "2027-01-24",
        categories: [
          { category: "Electronics & entertainment (excluding Apple and Beats)", deadline: "2027-01-24", note: "30 days from Dec 26, 2026." },
          { category: "Apple & Beats products and mobile phones (unlocked or pre-paid)", deadline: "2027-01-08", note: "14 days from Dec 26, 2026." },
          { category: "Most Target Plus items (excluding seasonal holiday décor)", deadline: "2027-01-24", note: "30 days from Dec 26, 2026." },
        ],
        note: "The holiday return window begins Dec 26, 2026. For all other merchandise the normal Target return policy applies (90 days for most unopened items).",
        ...retStatus("2027-01-24", today) };
    }
    return { ...base, note: "Target's holiday information page loaded but states no parseable 2026 holiday return deadline." };
  }
  if (key === "bestbuy") {
    const m = text.match(/Purchases made (October) (\d{1,2}), (\d{4}), through (December) (\d{1,2}), (\d{4}), have an extended return period through (January) (\d{1,2}), (\d{4})/i);
    if (m) {
      const deadline = isoDate3(m[7], m[8], m[9]);
      return { ...base, holiday_purchase_window: { start: isoDate3(m[1], m[2], m[3]), end: isoDate3(m[4], m[5], m[6]) }, holiday_return_deadline: deadline,
        categories: RETURN_FALLBACKS.bestbuy.categories, note: "Dates as stated on Best Buy's holiday FAQ; member and exclusion rows are Best Buy's published 2026 holiday terms.",
        ...retStatus(deadline, today) };
    }
    const fb = RETURN_FALLBACKS.bestbuy;
    return { ...base, confidence: "fallback", as_of: FALLBACK_AS_OF, holiday_purchase_window: fb.holiday_purchase_window, holiday_return_deadline: fb.holiday_return_deadline, categories: fb.categories, note: fb.note, ...retStatus(fb.holiday_return_deadline, today) };
  }
  if (key === "apple") {
    const m = text.match(/received between (November) (\d{1,2}), (\d{4}) and (December) (\d{1,2}), (\d{4}), may be returned through (January) (\d{1,2}), (\d{4})/i);
    if (m) {
      const deadline = isoDate3(m[7], m[8], m[9]);
      return { ...base, holiday_purchase_window: { start: isoDate3(m[1], m[2], m[3]), end: isoDate3(m[4], m[5], m[6]) }, holiday_return_deadline: deadline,
        note: "Eligible products received in the holiday window may be returned through the deadline above. iPhone purchases carrier-financed with T-Mobile or Verizon, and iPad purchases carrier-financed with Verizon, are not eligible and follow the standard return policy. Purchases made after Dec 25, 2026 follow the standard 14-day return policy.",
        ...retStatus(deadline, today) };
    }
    return { ...base, note: "Apple's returns page loaded but states no parseable 2026 holiday return deadline." };
  }
  if (key === "nike") {
    const m = text.match(/return or exchange within 60 days of an online order delivery or Nike store purchase/i);
    const fb = RETURN_FALLBACKS.nike;
    if (m) {
      return { ...base, confidence: "live", holiday_purchase_window: null, holiday_return_deadline: null, categories: null,
        note: "Nike's US returns page states the standard 60-day return window and no holiday extension: return or exchange within 60 days of an online order delivery or Nike store purchase. A gift bought in a Nike store on Black Friday, Nov 27, 2026, can go back until Jan 26, 2027 under the standard 60 days.",
        status: null, days_left: null };
    }
    return { ...base, confidence: "fallback", as_of: FALLBACK_AS_OF, holiday_purchase_window: null, holiday_return_deadline: null, categories: null,
      note: fb.note, status: null, days_left: null };
  }
  return { ...base, note: "No parseable 2026 holiday return deadline on this retailer's returns help page." };
}
export async function getReturns() {
  return cached("returns", async () => {
    const today = todayIso();
    const rows = await Promise.all(["amazon", "walmart", "target", "bestbuy", "apple", "nike"].map((k) => checkReturnRetailer(k, today)));
    const deadlines = rows
      .filter((r) => r.holiday_return_deadline)
      .map((r) => ({ retailer: r.retailer, name: r.name, date: r.holiday_return_deadline, days_left: r.days_left, status: r.status }))
      .sort((a, b) => a.date.localeCompare(b.date));
    return {
      ok: true, checked_at: new Date().toISOString(), retailers: rows,
      summary: {
        earliest_deadline: deadlines[0] || null,
        latest_deadline: deadlines[deadlines.length - 1] || null,
        with_deadline: deadlines.length,
        without_deadline: rows.length - deadlines.length,
        open: deadlines.filter((d) => d.status === "open").length,
      },
    };
  });
}

// --- store hours (live Walmart/Target/Walgreens/Home Depot + labelled fallbacks) ---
const HOURS_DATES = ["2026-12-24", "2026-12-25", "2026-12-31", "2027-01-01"];
const DATE_LABELS = { "2026-12-24": "Christmas Eve", "2026-12-25": "Christmas Day", "2026-12-31": "New Year's Eve", "2027-01-01": "New Year's Day" };
const HOURS_URLS = {
  walmart: "https://corporate.walmart.com/askwalmart/what-are-walmarts-holiday-2026-store-hours",
  target: "https://corporate.target.com/press/fact-sheet/2026/11/holiday-shopping-information",
  bestbuy: "https://www.bestbuy.com/site/help-topics/best-buy-holiday-faqs/pcmcat748300621076.c?id=pcmcat748300621076",
  costco: "https://www.costco.com/warehouse-locations",
  cvs: "https://www.cvs.com/content/holiday-hours",
  walgreens: "https://corporate.walgreens.com/holiday-hub/",
  starbucks: "https://www.starbucks.com/store-locator",
  "home-depot": "https://corporate.homedepot.com/news/company/store-holiday-hours-home-depot",
};
const HOURS_NAMES = { walmart: "Walmart", target: "Target", bestbuy: "Best Buy", costco: "Costco", cvs: "CVS", walgreens: "Walgreens", starbucks: "Starbucks", "home-depot": "Home Depot" };
const COSTCO_FALLBACK = {
  "2026-12-24": { open: true, hours: "10:00 AM – 5:00 PM" },
  "2026-12-25": { open: false, hours: null },
  "2026-12-31": { open: true, hours: "10:00 AM – 6:00 PM" },
  "2027-01-01": { open: false, hours: null },
};
const BESTBUY_HOURS_FALLBACK = {
  "2026-12-24": { open: true, hours: "8:00 AM – 7:00 PM" },
  "2026-12-25": { open: false, hours: null },
  "2026-12-31": { open: true, hours: "10:00 AM – 7:00 PM" },
  "2027-01-01": { open: true, hours: "10:00 AM – 8:00 PM" },
};
function normTime(t) {
  const m = t.trim().replace(/\./g, "").match(/(\d{1,2})(?::(\d{2}))?\s*([ap])m?/i);
  if (!m) return t.trim();
  return `${Number(m[1])}:${m[2] || "00"} ${m[3].toUpperCase() === "A" ? "AM" : "PM"}`;
}
function classifyHours(segment) {
  if (!segment) return null;
  const s = segment;
  if (/\bclosed\b/i.test(s)) return { open: false, hours: null };
  const range = s.match(/(\d{1,2}(?::\d{2})?\s*[ap]m?)\s*[—–\-]\s*(\d{1,2}(?::\d{2})?\s*[ap]m?)/i);
  if (range) return { open: true, hours: `${normTime(range[1])} – ${normTime(range[2])}` };
  const closeAt = s.match(/\bclose(?:s)?\s+(at|by)\s+(\d{1,2}(?::\d{2})?\s*[ap]m?)/i);
  if (closeAt) return { open: true, hours: `Close ${closeAt[1].toLowerCase()} ${normTime(closeAt[2])}${/local time/i.test(s) ? " local time" : ""}` };
  if (/open 6\s*am/i.test(s)) return { open: true, hours: "Open 6:00 AM" };
  if (/regular (?:posted )?hours/i.test(s)) return { open: true, hours: "Regular hours" };
  if (/hours vary/i.test(s)) return { open: true, hours: null, vary: true };
  if (/\ball stores open\b/i.test(s)) return { open: true, hours: null };
  return null;
}
function segmentToNextLabel(text, label, from, labels, cap) {
  let end = from + (cap || 250);
  for (const other of labels) {
    if (other === label) continue;
    const idx = text.toLowerCase().indexOf(other.toLowerCase(), from + label.length);
    if (idx >= 0 && idx < end) end = idx;
  }
  return text.slice(from, end);
}
function segmentToSentenceEnd(text, label, from) {
  const dot = text.indexOf(". ", from + label.length);
  const end = dot >= 0 ? Math.min(dot, from + 400) : from + 400;
  return text.slice(from, end);
}
function parseLiveHours(text, dates) {
  const labels = Object.values(DATE_LABELS);
  const out = {};
  for (const date of dates) {
    const label = DATE_LABELS[date];
    let found = null;
    const re = new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    let m;
    while ((m = re.exec(text)) !== null && !found) {
      const from = m.index;
      if (text.slice(from, from + 100).includes("?")) continue;
      found = classifyHours(segmentToNextLabel(text, label, from, labels, 250))
        || classifyHours(segmentToSentenceEnd(text, label, from));
    }
    out[date] = found
      ? { date, label, open: found.open, hours: found.hours, ...(found.vary ? { note: "Store hours vary by location — check the store locator." } : {}) }
      : { date, label, open: null, hours: null, note: "This retailer's holiday-hours page states no hours for this date." };
  }
  return out;
}
function normalizeHoursText(text) {
  return text
    .replace(/\b(Dec|Jan|Nov|Feb|Sept?|Oct|Aug)\./g, "$1")
    .replace(/\ba\.m\./gi, "am")
    .replace(/\bp\.m\./gi, "pm")
    .replace(/’/g, "'");
}
async function checkHoursRetailer(key, dates) {
  const url = HOURS_URLS[key];
  const fetchedAt = new Date().toISOString();
  const base = { retailer: key, name: HOURS_NAMES[key], source_url: url, fetched_at: fetchedAt, confidence: "live", hours: null };
  const fallback = (table, note) => ({ ...base, confidence: "fallback", as_of: FALLBACK_AS_OF,
    hours: dates.map((d) => ({ date: d, label: DATE_LABELS[d], open: table[d].open, hours: table[d].hours })), note });
  const unpublished = (note) => ({ ...base, confidence: "unpublished",
    hours: dates.map((d) => ({ date: d, label: DATE_LABELS[d], open: null, hours: null })), note });
  const r = await fetchText(url);
  if (!r.ok) {
    if (key === "costco") return fallback(COSTCO_FALLBACK, "Costco's warehouse locator could not be fetched, so these are the hours listed on Costco warehouse pages as checked Dec 2, 2026 — Costco publishes holiday hours per warehouse, not one national page. Executive members enter an hour earlier; hours vary by warehouse, so check yours.");
    if (key === "bestbuy") return fallback(BESTBUY_HOURS_FALLBACK, "Best Buy's holiday FAQ could not be fetched, so these are Best Buy's 2025-pattern hours as reported by multiple trackers — NOT a confirmed 2026 publication. Verify with the Best Buy store locator.");
    if (key === "cvs") return unpublished("CVS has published no 2026 holiday hours as of Dec 6, 2026, and its site denies automated fetch. In 2025 CVS stores were open on Christmas Day with hours varying by location (most 10 a.m.–8 p.m.; most pharmacy counters closed). Check the CVS store locator.");
    return { ...base, confidence: "unreachable", hours: dates.map((d) => ({ date: d, label: DATE_LABELS[d], open: null, hours: null })), note: `Could not fetch ${HOURS_NAMES[key]}'s holiday-hours page (HTTP ${r.status || "connection failed"}); no hours data available from this source.` };
  }
  const text = normalizeHoursText(stripHtml(r.text));
  const hasHolidayText = /christmas eve|christmas day|new year/i.test(text);
  if (!hasHolidayText) {
    if (key === "costco") return fallback(COSTCO_FALLBACK, "Costco's warehouse locator loads hours per warehouse in JavaScript and states no holiday hours in the fetched page, so these are the hours listed on Costco warehouse pages as checked Dec 2, 2026 — Costco publishes holiday hours per warehouse, not one national page. Executive members enter an hour earlier; hours vary by warehouse, so check yours.");
    if (key === "bestbuy") return fallback(BESTBUY_HOURS_FALLBACK, "Best Buy's holiday FAQ loaded but states no parseable 2026 hours, so these are Best Buy's 2025-pattern hours as reported by multiple trackers — NOT a confirmed 2026 publication. Verify with the Best Buy store locator.");
    if (key === "starbucks") return unpublished("Starbucks publishes no national holiday-hours schedule — hours are set per store. Most company-operated cafes are closed Christmas Day (some airport and hospital locations stay open); most are open Christmas Eve with an early close. Check the Starbucks app or store locator for your store.");
    return { ...base, confidence: "unreachable", hours: dates.map((d) => ({ date: d, label: DATE_LABELS[d], open: null, hours: null })), note: `${HOURS_NAMES[key]}'s page loaded but states no holiday hours.` };
  }
  const parsed = parseLiveHours(text, dates);
  const notes = {
    walmart: "Hours may vary by location — check the Walmart Store Finder.",
    target: "Hours may vary by location — check the Target store locator. Starbucks inside Target follows the host store.",
    walgreens: "About 5,500 Walgreens pharmacies are open Christmas Day and New Year's Day, with hours varying by location.",
    "home-depot": "Hours can vary by location — check the Home Depot store locator. Online customer care is closed Christmas Day.",
  };
  return { ...base, hours: dates.map((d) => parsed[d]), ...(notes[key] ? { note: notes[key] } : {}) };
}
export async function getHours() {
  return cached("hours", async () => {
    const dates = [...HOURS_DATES];
    const retailerRows = await Promise.all(["walmart", "target", "bestbuy", "costco", "cvs", "walgreens", "starbucks", "home-depot"].map((k) => checkHoursRetailer(k, dates)));
    const perDateNamed = dates.map((d) => {
      const open = [], closed = [], unknown = [];
      for (const r of retailerRows) {
        const h = r.hours.find((x) => x.date === d);
        if (!h) continue;
        if (h.open === true) open.push(r.name);
        else if (h.open === false) closed.push(r.name);
        else unknown.push(r.name);
      }
      return { date: d, label: DATE_LABELS[d], open, closed, unknown };
    });
    return { ok: true, dates, checked_at: new Date().toISOString(), retailers: retailerRows, summary: { per_date: perDateNamed } };
  });
}

// --- crypto year-end (CoinGecko free API, BTC/ETH) ----------------------
const CG_DELAY_MS = 1200;
const CG_TIMEOUT_MS = 15000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round2 = (n) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
const pctOf = (now, then) => (typeof now === "number" && typeof then === "number" && then !== 0 ? ((now - then) / then) * 100 : null);
async function cgFetch(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), CG_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { "User-Agent": "benjiworks-holiday-guide/1.0" }, signal: ctrl.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON */ }
    return { status: res.status, json };
  } catch { return { status: 0, json: null }; } finally { clearTimeout(t); }
}
function analyzeCrypto(prices, nowPrice) {
  const last = prices[prices.length - 1];
  const lastTs = last[0];
  const now = typeof nowPrice === "number" ? nowPrice : last[1];
  const nearestAtOrBefore = (ts) => { let best = null; for (const [t, p] of prices) { if (t <= ts) best = [t, p]; else break; } return best; };
  const firstAtOrAfter = (ts) => { for (const [t, p] of prices) { if (t >= ts) return [t, p]; } return null; };
  const p7 = nearestAtOrBefore(lastTs - 7 * 86400000);
  const dec1Ts = Date.UTC(2026, 11, 1);
  const decPts = prices.filter(([t]) => t >= dec1Ts);
  const dec1 = decPts.length ? decPts[0] : null;
  let decHigh = null, decLow = null;
  for (const [, p] of decPts) {
    if (decHigh === null || p > decHigh) decHigh = p;
    if (decLow === null || p < decLow) decLow = p;
  }
  if (now > decHigh) decHigh = now;
  if (decLow === null || now < decLow) decLow = now;
  const jan1 = firstAtOrAfter(Date.UTC(2026, 0, 1));
  const priorDecembers = [];
  const dec2025 = prices.filter(([t]) => t >= Date.UTC(2025, 11, 1) && t < Date.UTC(2026, 0, 1));
  if (dec2025.length >= 2) {
    const from = dec2025[0], to = dec2025[dec2025.length - 1];
    priorDecembers.push({ year: 2025, return_pct: round2(pctOf(to[1], from[1])), coverage: "partial",
      from: new Date(from[0]).toISOString().slice(0, 10), to: new Date(to[0]).toISOString().slice(0, 10),
      note: "Free-tier history only reaches 365 days back (series starts Dec 7, 2025), so Dec 1-6, 2025 is not included. No earlier December is available on the free tier." });
  }
  return {
    change_7d_pct: p7 ? round2(pctOf(now, p7[1])) : null,
    change_december_pct: dec1 ? round2(pctOf(now, dec1[1])) : null,
    change_ytd_pct: jan1 ? round2(pctOf(now, jan1[1])) : null,
    december_high_usd: decHigh, december_low_usd: decLow,
    december_window: { from: "2026-12-01", dec_1_price_usd: dec1 ? dec1[1] : null, points_in_window: decPts.length },
    ytd_window: { from: "2026-01-01", jan_1_price_usd: jan1 ? jan1[1] : null },
    prior_decembers: priorDecembers,
    series: { points: prices.length, first: new Date(prices[0][0]).toISOString().slice(0, 10), last: new Date(lastTs).toISOString() },
  };
}
async function checkCryptoToken(symbol, coinId) {
  const cur = await cgFetch(`https://api.coingecko.com/api/v3/simple/price?ids=${coinId}&vs_currencies=usd&include_24hr_change=true`);
  await sleep(CG_DELAY_MS);
  const chart = await cgFetch(`https://api.coingecko.com/api/v3/coins/${coinId}/market_chart?vs_currency=usd&days=365`);
  await sleep(CG_DELAY_MS);
  if (chart.status === 429 || cur.status === 429) return { symbol, error: "coingecko_rate_limited", note: "CoinGecko rate-limited the request (free tier ~5–15/min). Try again shortly." };
  if (chart.status !== 200 || !chart.json || !Array.isArray(chart.json.prices) || chart.json.prices.length < 2) {
    if (cur.status === 200 && cur.json && cur.json[coinId] && typeof cur.json[coinId].usd === "number") {
      return { symbol, price_usd: cur.json[coinId].usd, change_24h_pct: round2(cur.json[coinId].usd_24h_change), change_7d_pct: null, change_december_pct: null, change_ytd_pct: null, december_high_usd: null, december_low_usd: null, prior_decembers: [], note: "History unavailable — current price only." };
    }
    return { symbol, error: "unavailable", note: `CoinGecko returned HTTP ${chart.status || cur.status || "connection failed"}; no price data right now.` };
  }
  const prices = chart.json.prices.map(([ts, p]) => [Number(ts), Number(p)]).filter(([, p]) => Number.isFinite(p)).sort((a, b) => a[0] - b[0]);
  const curPrice = cur.status === 200 && cur.json && cur.json[coinId] ? cur.json[coinId].usd : null;
  const a = analyzeCrypto(prices, curPrice);
  return {
    symbol, price_usd: curPrice !== null ? curPrice : prices[prices.length - 1][1],
    change_24h_pct: cur.status === 200 && cur.json && cur.json[coinId] ? round2(cur.json[coinId].usd_24h_change) : null,
    change_7d_pct: a.change_7d_pct, change_december_pct: a.change_december_pct, change_ytd_pct: a.change_ytd_pct,
    december_high_usd: a.december_high_usd, december_low_usd: a.december_low_usd,
    prior_decembers: a.prior_decembers, december_window: a.december_window, ytd_window: a.ytd_window, series: a.series,
  };
}
export async function getCrypto() {
  return cached("crypto", async () => {
    const tokens = [];
    for (const [symbol, coinId] of [["BTC", "bitcoin"], ["ETH", "ethereum"]]) {
      tokens.push(await checkCryptoToken(symbol, coinId));
    }
    return {
      ok: tokens.every((t) => !t.error),
      as_of: new Date().toISOString(),
      tokens,
      notes: [
        "December window is Dec 1, 2026 00:00 UTC to now; YTD is Jan 1, 2026 to now; 7d change is computed from the daily chart series. December high/low are the extremes of the daily 00:00 UTC points plus the current price — intraday extremes within a day are not captured by the daily series. Prior Decembers: the CoinGecko free tier only reaches 365 days back, so only Dec 2025 is available and only from Dec 7 — it is labelled partial, and no earlier December is reported rather than invented.",
        "Prices are live at page time. This reports market performance; it is not investment advice and does not predict prices.",
      ],
    };
  });
}

// --- market year-end (Yahoo Finance keyless chart API) ------------------
const YAHOO_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
async function fetchYahooChart(symbol, range) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { "User-Agent": YAHOO_UA, Accept: "application/json" }, signal: ctrl.signal });
    if (!res.ok) return { ok: false, error: `yahoo_http_${res.status}` };
    const data = await res.json();
    const chart = data && data.chart;
    if (!chart || chart.error || !chart.result || !chart.result[0]) return { ok: false, error: "unavailable" };
    return { ok: true, result: chart.result[0] };
  } catch (e) {
    return { ok: false, error: e && e.name === "AbortError" ? "timeout" : "fetch_failed" };
  } finally {
    clearTimeout(timer);
  }
}
function buildSeries(result) {
  const ts = result.timestamp || [];
  const quote = (result.indicators && result.indicators.quote && result.indicators.quote[0]) || {};
  const closes = quote.close || [];
  const adj = (result.indicators && result.indicators.adjclose && result.indicators.adjclose[0] && result.indicators.adjclose[0].adjclose) || null;
  const series = [];
  for (let i = 0; i < ts.length; i++) {
    const c = adj && adj[i] != null ? adj[i] : closes[i];
    if (c == null || !Number.isFinite(c)) continue;
    series.push({ t: ts[i], close: c });
  }
  return series;
}
function computeSanta(series) {
  const n = series.length;
  if (n < 8) return null;
  const current = round2(pctOf(series[n - 1].close, series[n - 8].close));
  if (current === null) return null;
  const latest = new Date(series[n - 1].t * 1000);
  const latestYear = latest.getUTCFullYear();
  const month = latest.getUTCMonth();
  const day = latest.getUTCDate();
  const prior = [];
  for (let y = latestYear - 5; y <= latestYear - 1; y++) {
    const target = Date.UTC(y, month, day) / 1000;
    let idx = -1;
    for (let i = 0; i < n; i++) { if (series[i].t <= target) idx = i; else break; }
    if (idx >= 7) {
      const r = round2(pctOf(series[idx].close, series[idx - 7].close));
      if (r !== null) prior.push(r);
    }
  }
  return {
    current_7d_window_return_pct: current,
    prior_5yr_avg_7d_window_return_pct: prior.length ? round2(prior.reduce((a, b) => a + b, 0) / prior.length) : null,
    years_sampled: prior.length,
    window_definition: "7-trading-day window ending at the latest close; prior-year windows end on the closest trading day to the same month-day",
  };
}
async function checkOneTicker(symbol) {
  const fetched = await fetchYahooChart(symbol, "5y");
  if (!fetched.ok) return { symbol, error: "unavailable", source_detail: fetched.error };
  const result = fetched.result;
  const meta = result.meta || {};
  const series = buildSeries(result);
  if (series.length === 0) return { symbol, error: "unavailable", source_detail: "no_daily_bars" };
  const n = series.length;
  const last = series[n - 1];
  const isoDate = (tsSeconds) => new Date(tsSeconds * 1000).toISOString().slice(0, 10);
  const out = { symbol, name: meta.longName || meta.shortName || null, exchange: meta.exchangeName || meta.fullExchangeName || null,
    currency: meta.currency || "USD", last: round2(last.close), as_of: isoDate(last.t), bars: n };
  out.change_pct_day = n >= 2 ? round2(pctOf(last.close, series[n - 2].close)) : null;
  out.change_pct_5d = n >= 6 ? round2(pctOf(last.close, series[n - 6].close)) : null;
  const m1Target = last.t - 30 * 86400;
  let m1 = null;
  for (let i = 0; i < n; i++) { if (series[i].t <= m1Target) m1 = series[i]; else break; }
  out.change_pct_1m = m1 ? round2(pctOf(last.close, m1.close)) : null;
  const ytdTarget = Date.UTC(new Date(last.t * 1000).getUTCFullYear(), 0, 1) / 1000;
  let ytdBase = null;
  for (let i = 0; i < n; i++) { if (series[i].t < ytdTarget) ytdBase = series[i]; else break; }
  out.change_pct_ytd = ytdBase ? round2(pctOf(last.close, ytdBase.close)) : null;
  out.santa_rally = computeSanta(series);
  return out;
}
export async function getMarket() {
  return cached("market", async () => {
    const tickers = await Promise.all(["SPY", "QQQ", "DIA", "IWM"].map((s) => checkOneTicker(s)));
    const asOf = tickers.filter((r) => r.as_of).map((r) => r.as_of).sort().pop() || null;
    return {
      ok: tickers.every((t) => !t.error),
      tickers, as_of: asOf, generated_at: new Date().toISOString(),
      data_source: "Yahoo Finance chart API (query1.finance.yahoo.com), unofficial keyless endpoint. Prices are as of the latest daily bar; markets are closed on weekends and holidays, so a weekend call reports the last trading day's close. Returns are computed on adjusted closes.",
    };
  });
}

// --- shared formatters for the pages ------------------------------------
export { fmtDate, fmtMoney, fmtPct, daysLeft, todayIso };

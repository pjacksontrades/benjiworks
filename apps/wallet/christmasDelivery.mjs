// BenjiWorks Christmas Delivery Cutoff Check — service #17.
// POST /api/christmas-delivery, $0.01 per call, x402 on Base mainnet.
// One call returns the last days to order/ship for delivery by Christmas:
//   (1) the carriers' published ship-by tables (USPS live-scraped from
//       usps.com; UPS and FedEx from their published 2026 schedules as a
//       labelled fallback, because UPS denies automated fetch and FedEx
//       publishes its table as a PDF), and
//   (2) each requested retailer's own published position, live-scraped
//       from its holiday help page.
//
// HONEST-LIMITS NOTE (verified 2026-12-06, before this service shipped):
// none of the six retailers publishes a single national 2026 order-by
// cutoff on its own help pages — Amazon has not published one since 2019
// (it marks items "Arrives before Christmas" per item at checkout),
// Walmart states outright it does not guarantee delivery by Dec 25, and
// Target, Best Buy, Apple and Nike publish no 2026 cutoff list either.
// So the retailer layer reports what each retailer's page ACTUALLY says
// (live-scraped statement, cutoffs null where nothing is published) and
// never invents a cutoff. A retailer cutoff is returned ONLY if its page
// states one in words. Curated fallback dates are used ONLY for the
// carrier tables (UPS/FedEx) and Best Buy, and ONLY when labelled
// confidence "fallback" with as_of — never presented as live-scraped.
// Amazon blocks automated access to its help pages outright ("Access
// restricted ... unauthorized AI agent"); the engine reports that block
// instead of pretending a fetch succeeded.
// Keyless fetch, browser User-Agent, 10s timeout per source, parallel.

export const CHRISTMAS_PRICE_USD = 0.01;
export const DEFAULT_RETAILERS = ["amazon", "walmart", "target", "bestbuy"];
export const DEFAULT_DELIVER_BY = "2026-12-24";
export const ALL_RETAILERS = ["amazon", "walmart", "target", "bestbuy", "apple", "nike"];

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const FETCH_TIMEOUT_MS = 10000;
const FALLBACK_AS_OF = "2026-12-06";

// --- date helpers -------------------------------------------------------
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
function pad2(n) { return String(n).padStart(2, "0"); }
// "Thursday, Dec. 17" / "Dec 23" / "December 24" -> "2026-12-17" (year = deliver_by year)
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
function withStatus(services, today) {
  return services.map((s) => {
    const dl = daysLeft(s.last_day_to_ship, today);
    return { ...s, status: dl < 0 ? "passed" : dl === 0 ? "today" : "open", days_left: dl };
  });
}

// --- fetch helpers ------------------------------------------------------
async function fetchText(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" } });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } catch (e) {
    return { ok: false, status: 0, text: "", error: e && e.name === "AbortError" ? "timeout" : String((e && e.message) || e) };
  } finally {
    clearTimeout(t);
  }
}
function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&reg;/gi, "")
    .replace(/&trade;/gi, "")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
}

// --- carrier fallback tables -------------------------------------------
// Curated from the carriers' own published 2026 schedules, corroborated
// 2026-12-06 by independent reads of those documents (USPS holiday page,
// UPS 2026 Year-End Holiday Schedule, FedEx 2026 Peak Last-Day-to-Ship
// PDF). Used ONLY when the live fetch cannot be parsed; always labelled
// confidence "fallback" with as_of. Never presented as live-scraped.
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

// USPS domestic table: summary="2026 Holiday Shipping Dates for
// Contiguous U.S. (Lower 48 States)", rows <th scope="row">Service</th>
// <td><p>Weekday, Mon. DD</p></td>. Verified live 2026-12-06.
function parseUsps(html, year) {
  const tableMatch = html.match(/<table[^>]*summary="[^"]*Contiguous U\.S\.[^"]*"[^>]*>([\s\S]*?)<\/table>/i);
  if (!tableMatch) return null;
  const rows = [];
  const re = /<th[^>]*scope="row"[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>\s*<p>([^<]+)<\/p>/gi;
  let m;
  while ((m = re.exec(tableMatch[1])) !== null) {
    const service = stripHtml(m[1]).replace(/\s+Service\s*$/i, " Service").trim();
    const date = parseMonthDay(m[2], year);
    if (service && date) rows.push({ service, last_day_to_ship: date });
  }
  return rows.length >= 3 ? rows : null;
}

async function checkCarrier(key, year, today) {
  const url = CARRIER_URLS[key];
  const fetchedAt = new Date().toISOString();
  let services = null;
  let confidence = "fallback";
  let note = "";
  try {
    const r = await fetchText(url);
    if (r.ok && key === "usps") {
      services = parseUsps(r.text, year);
      if (services) confidence = "live";
    }
    // UPS denies automated fetch (Access Denied) and FedEx publishes its
    // table as a PDF, which this engine does not parse — both fall through
    // to the curated fallback below, labelled as such.
  } catch (_e) { /* fall through to fallback */ }
  if (!services) {
    services = CARRIER_FALLBACK[key].map((s) => ({ ...s }));
    note = key === "ups"
      ? "UPS denies automated fetch of its holiday schedule page, so these are UPS's published 2026 Year-End Holiday Schedule dates as corroborated by independent reads, not a live scrape."
      : key === "fedex"
        ? "FedEx publishes its 2026 holiday table as a PDF, which this engine does not parse, so these are FedEx's published 2026 Peak Last-Day-to-Ship dates as corroborated by independent reads, not a live scrape."
        : "Live USPS page could not be parsed, so these are USPS's published 2026 holiday dates as corroborated by independent reads, not a live scrape.";
  } else if (key === "usps") {
    note = "Recommended dates for delivery before Dec 25, contiguous US (lower 48 states).";
  }
  const out = {
    carrier: key,
    source_url: url,
    fetched_at: fetchedAt,
    confidence,
    services: withStatus(services, today),
  };
  if (confidence === "fallback") out.as_of = FALLBACK_AS_OF;
  if (note) out.note = note;
  return out;
}

// --- retailer layer -----------------------------------------------------
const RETAILER_URLS = {
  amazon: "https://www.amazon.com/gp/help/customer/display.html?nodeId=201074290",
  walmart: "https://corporate.walmart.com/askwalmart/when-should-i-order-from-walmart-for-delivery-before-christmas-2026",
  target: "https://corporate.target.com/press/fact-sheet/2026/11/holiday-shopping-information",
  bestbuy: "https://www.bestbuy.com/site/help-topics/best-buy-holiday-faqs/pcmcat748300621076.c?id=pcmcat748300621076",
  apple: "https://www.apple.com/shop/help/shipping_delivery",
  nike: "https://www.nike.com/help/a/holiday-shipping",
};
const RETAILER_NAMES = {
  amazon: "Amazon", walmart: "Walmart", target: "Target",
  bestbuy: "Best Buy", apple: "Apple", nike: "Nike",
};
// Best Buy 2025-pattern times, reported Dec 4, 2026 — NOT a confirmed
// 2026 publication. Labelled fallback only; verify at checkout.
const BESTBUY_FALLBACK = [
  { service: "Standard shipping", last_day_to_ship: "2026-12-17", note: "2025 pattern, unconfirmed for 2026" },
  { service: "Next-day delivery", last_day_to_ship: "2026-12-23", note: "order by 10:30 a.m. CT; 2025 pattern, unconfirmed for 2026" },
  { service: "Same-day delivery", last_day_to_ship: "2026-12-24", note: "order by noon local; 2025 pattern, unconfirmed for 2026" },
  { service: "Store / curbside pickup", last_day_to_ship: "2026-12-24", note: "order by 5 p.m. local, pick up by 7 p.m.; 2025 pattern, unconfirmed for 2026" },
];

function sentenceAround(text, regex) {
  const m = text.match(regex);
  if (!m) return null;
  const start = Math.max(0, m.index - 40);
  const end = Math.min(text.length, m.index + m[0].length + 220);
  return text.slice(start, end).replace(/^\S*\s/, "").trim();
}

async function checkRetailer(key, year, today) {
  const url = RETAILER_URLS[key];
  const fetchedAt = new Date().toISOString();
  const base = { retailer: key, name: RETAILER_NAMES[key], source_url: url, fetched_at: fetchedAt, confidence: "live", cutoffs: null };
  const r = await fetchText(url);
  if (!r.ok) {
    if (key === "bestbuy") {
      return { ...base, confidence: "fallback", as_of: FALLBACK_AS_OF, cutoffs: withStatus(BESTBUY_FALLBACK, today),
        note: "Best Buy's holiday FAQ could not be fetched, so these are Best Buy's 2025-pattern times as reported Dec 4, 2026 — not a confirmed 2026 publication. Verify the delivery date at checkout." };
    }
    return { ...base, confidence: "unreachable", cutoffs: null,
      note: `Could not fetch ${RETAILER_NAMES[key]}'s holiday help page (HTTP ${r.status || "connection failed"}); no cutoff data available from this source.` };
  }
  const text = stripHtml(r.text);
  if (key === "amazon") {
    if (/access restricted|unauthorized AI agent/i.test(text)) {
      return { ...base, cutoffs: null, guarantees_delivery_by_christmas: null,
        note: "Amazon blocks automated access to its help pages and has published no national 2026 order-by cutoff since 2019; the date that counts is the delivery date shown per item at checkout (items are marked 'Arrives before Christmas')." };
    }
  }
  if (key === "walmart") {
    const noGuarantee = /Walmart does not guarantee delivery by [^.]+/i.exec(text);
    const depends = /Delivery dates depend on the item[^.]+/i.exec(text);
    const parts = [depends ? depends[0] : null, noGuarantee ? noGuarantee[0] : null]
      .filter(Boolean).map((p) => (p.endsWith(".") ? p : p + "."));
    return { ...base, cutoffs: null, guarantees_delivery_by_christmas: false,
      note: parts.join(" ") ||
        "Walmart publishes no 2026 order-by cutoff; check the estimated delivery date at checkout." };
  }
  if (key === "target") {
    const hours = /Christmas Eve.{0,120}?close by 8 p\.m\. local time/i.exec(text);
    const check = /check Target\.com or the Target app[^.]+/i.exec(text);
    const parts = [
      hours ? "Christmas Eve (Dec. 24): all stores close by 8 p.m. local time." : null,
      check ? check[0].charAt(0).toUpperCase() + check[0].slice(1) + "." : null,
      "Christmas Day (Dec. 25): all stores closed.",
    ].filter(Boolean);
    return { ...base, cutoffs: null,
      note: parts.join(" ") ||
        "Target publishes no 2026 order-by cutoff; pickup and delivery times are shown per item on Target.com or in the app." };
  }
  if (key === "apple") {
    const checkout = /Delivery options and timeframes[^.]+presented during check-out/i.exec(text);
    return { ...base, cutoffs: null,
      note: checkout ? checkout[0] + "." : "Apple publishes no 2026 holiday order-by cutoff; delivery options and timeframes are shown at checkout." };
  }
  if (key === "nike") {
    if (!/holiday|christmas|dec\.?\s*\d{1,2}/i.test(text)) {
      return { ...base, cutoffs: null,
        note: "Nike's US holiday-shipping help article carries no 2026 cutoff (the page loads with no holiday delivery dates); Nike shows the estimated delivery date at checkout." };
    }
    return { ...base, cutoffs: null,
      note: "Nike's US holiday-shipping help article states no parseable 2026 cutoff; Nike shows the estimated delivery date at checkout." };
  }
  if (key === "bestbuy") {
    // If the FAQ ever loads, extract any stated next-day / same-day /
    // pickup dates in words; otherwise fall back to the labelled pattern.
    const found = [];
    const patterns = [
      [/next-day delivery[^.]{0,160}?(December \d{1,2}|Dec\.? \d{1,2})/i, "Next-day delivery"],
      [/same-day delivery[^.]{0,160}?(December \d{1,2}|Dec\.? \d{1,2})/i, "Same-day delivery"],
      [/pickup[^.]{0,160}?(December \d{1,2}|Dec\.? \d{1,2})/i, "Store / curbside pickup"],
    ];
    for (const [re, label] of patterns) {
      const m = text.match(re);
      if (m) {
        const date = parseMonthDay(m[1], year);
        if (date) found.push({ service: label, last_day_to_ship: date });
      }
    }
    if (found.length) return { ...base, cutoffs: withStatus(found, today), note: "Dates as stated on Best Buy's holiday FAQ." };
    return { ...base, confidence: "fallback", as_of: FALLBACK_AS_OF, cutoffs: withStatus(BESTBUY_FALLBACK, today),
      note: "Best Buy's holiday FAQ loaded but states no parseable 2026 cutoff, so these are Best Buy's 2025-pattern times as reported Dec 4, 2026 — not a confirmed 2026 publication. Verify the delivery date at checkout." };
  }
  return { ...base, cutoffs: null, note: "No parseable 2026 cutoff on this retailer's holiday help page." };
}

// --- main ---------------------------------------------------------------
export async function checkChristmasDelivery(input) {
  const body = input && typeof input === "object" ? input : {};
  let retailers = body.retailers;
  let inputSource = "request";
  if (retailers === undefined) {
    retailers = [...DEFAULT_RETAILERS];
    inputSource = "defaults (no retailers supplied with the paid request — ran on the default retailer set)";
  }
  if (!Array.isArray(retailers) || retailers.length === 0) {
    return { ok: false, error: "retailers must be a non-empty array, subset of [amazon, walmart, target, bestbuy, apple, nike]" };
  }
  const bad = retailers.filter((x) => typeof x !== "string" || !ALL_RETAILERS.includes(x.toLowerCase()));
  if (bad.length) {
    return { ok: false, error: `unknown retailer(s): ${bad.join(", ")} — use a subset of [amazon, walmart, target, bestbuy, apple, nike]` };
  }
  retailers = [...new Set(retailers.map((x) => x.toLowerCase()))];
  let deliverBy = body.deliver_by;
  if (deliverBy === undefined) {
    deliverBy = DEFAULT_DELIVER_BY;
    if (inputSource === "request") inputSource = "defaults (no deliver_by supplied — ran for delivery by 2026-12-24)";
  }
  if (typeof deliverBy !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(deliverBy) || Number.isNaN(Date.parse(deliverBy + "T00:00:00Z"))) {
    return { ok: false, error: "deliver_by must be a date string YYYY-MM-DD" };
  }
  const year = Number(deliverBy.slice(0, 4));
  const today = todayIso();
  const [carriers, retailerRows] = await Promise.all([
    Promise.all(["usps", "ups", "fedex"].map((k) => checkCarrier(k, year, today))),
    Promise.all(retailers.map((k) => checkRetailer(k, year, today))),
  ]);
  const allServices = carriers.flatMap((c) => c.services.map((s) => ({ ...s, carrier: c.carrier })));
  const open = allServices.filter((s) => s.status === "open");
  const next = open.slice().sort((a, b) => a.last_day_to_ship.localeCompare(b.last_day_to_ship))[0] || null;
  return {
    ok: true,
    deliver_by: deliverBy,
    checked_at: new Date().toISOString(),
    carriers,
    retailers: retailerRows,
    summary: {
      next_deadline: next ? { what: `${next.carrier.toUpperCase()} ${next.service}`, date: next.last_day_to_ship, days_left: next.days_left } : null,
      open: open.length,
      passed: allServices.filter((s) => s.status === "passed").length,
      today: allServices.filter((s) => s.status === "today").length,
    },
    notes: [
      "Carrier dates are the carriers' published last days to ship for delivery by Dec 24/25, 2026. Retailers publish no single national 2026 order-by cutoff — their entries report what each retailer's own holiday help page actually states.",
      "Dates are recommendations, not guarantees; the delivery date shown at checkout for the item and address is the one that counts.",
    ],
    input_source: inputSource,
  };
}

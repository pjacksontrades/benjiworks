// BenjiWorks Holiday Return Deadline Check — service #23.
// POST /api/holiday-return-deadline, $0.01 per call, x402 on Base mainnet.
// One call returns, per retailer, the extended holiday return deadline
// for gifts bought in the 2026 holiday window, plus the standard return
// window and the category exceptions that carry a different date.
//
// RESEARCH FINDINGS (verified 2026-12-06, before this service shipped):
// - Apple: LIVE from apple.com/shop/help/returns_refund — products
//   received Nov 6 – Dec 25, 2026 returnable through Jan 8, 2027;
//   standard window 14 days.
// - Walmart: LIVE from corporate.walmart.com/askwalmart — most eligible
//   items bought Oct 1 – Dec 31, 2026 returnable through Jan 31, 2027;
//   standard window 90 days (electronics 30, wireless phones 14).
// - Target: LIVE from corporate.target.com holiday fact sheet — purchases
//   Nov 1 – Dec 24, 2026, window begins Dec 26: electronics &
//   entertainment (excl. Apple/Beats) by Jan 24, 2027; Apple & Beats and
//   mobile phones by Jan 8, 2027; most Target Plus items by Jan 24, 2027;
//   standard window 90 days.
// - Amazon: BLOCKED — help pages return the "Access restricted ...
//   unauthorized AI agent" page. Fallback is Amazon's announced 2026
//   policy as corroborated by independent reads (seller announcement
//   Oct 16, 2026; TheStreet; BoxTrack; newsforshopping): most items
//   bought Nov 1 – Dec 31, 2026 returnable through Jan 31, 2027;
//   Apple-brand products through Jan 15, 2027; standard 30 days.
// - Best Buy: UNREACHABLE — bestbuy.com returns HTTP 000 from this
//   environment (same as service #17). Fallback is Best Buy's published
//   2026 holiday FAQ (effective Nov 29, 2026) as corroborated by
//   independent reads (pango.ai; returnclock.com; jkookshopping.com):
//   purchases Oct 30 – Dec 31, 2026 returnable through Jan 15, 2027;
//   My Best Buy Plus/Total members Oct 30 – Dec 3 through Jan 31, 2027,
//   Dec 4+ 60 days; activatable devices 14 days; standard 15 days.
// - Nike: NO US holiday extension for 2026 — the US returns page prints
//   no extended dates; the standard 60-day window (from delivery or
//   store purchase) already covers holiday gifts. Fallback reports that
//   plainly with deadline null, never inventing a date. (Nike UK does
//   have a festive 60-day extension Nov 1 – Dec 31, but that is the UK
//   store, not the US one this service covers.)
//
// HONEST-LIMITS RULE: a deadline is returned ONLY if the retailer's own
// page states it (live) or the retailer's published 2026 policy was
// corroborated by independent reads (labelled fallback with as_of).
// Where a retailer publishes no holiday deadline, the response says so.
// Keyless fetch, browser User-Agent, 10s timeout per source, parallel.

export const RETURN_PRICE_USD = 0.01;
export const DEFAULT_RETAILERS = ["amazon", "walmart", "target", "bestbuy", "apple", "nike"];
export const ALL_RETAILERS = ["amazon", "walmart", "target", "bestbuy", "apple", "nike"];

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const FETCH_TIMEOUT_MS = 10000;
const FALLBACK_AS_OF = "2026-12-06";

// --- date helpers -------------------------------------------------------
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
function pad2(n) { return String(n).padStart(2, "0"); }
function isoDate(monthName, day, year) {
  // Accept full month names ("January") or abbreviations ("Jan", "Jan.")
  const m = MONTHS[monthName.toLowerCase().replace(".", "").slice(0, 3)];
  if (!m) return null;
  return `${year}-${pad2(m)}-${pad2(Number(day))}`;
}
function todayIso() { return new Date().toISOString().slice(0, 10); }
function daysLeft(iso, today) {
  return Math.round((Date.parse(iso + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400000);
}
function addDays(iso, n) {
  const d = new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000);
  return d.toISOString().slice(0, 10);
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
    .replace(/&rsquo;|&#8217;/gi, "'")
    .replace(/&lsquo;|&#8216;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/’/g, "'")
    .replace(/‘/g, "'")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
}

// --- retailer sources ---------------------------------------------------
const RETAILER_URLS = {
  amazon: "https://www.amazon.com/gp/help/customer/display.html?nodeId=GKMQC26VQQMM8XSW",
  walmart: "https://corporate.walmart.com/askwalmart/what-is-walmarts-holiday-return-policy",
  target: "https://corporate.target.com/press/fact-sheet/2026/11/holiday-shopping-information",
  bestbuy: "https://www.bestbuy.com/site/help-topics/best-buy-holiday-faqs/pcmcat748300621076.c?id=pcmcat748300621076",
  apple: "https://www.apple.com/shop/help/returns_refund",
  nike: "https://www.nike.com/help/a/returns",
};
const RETAILER_NAMES = {
  amazon: "Amazon", walmart: "Walmart", target: "Target",
  bestbuy: "Best Buy", apple: "Apple", nike: "Nike",
};
// Published standard windows (days) — the retailers' own standing
// policies, corroborated 2026-12-06 by independent reads of their help
// pages and trackers. Not live-scraped per call; the holiday deadline
// is the live/fallback value, the standard window is the standing rule.
const STANDARD_WINDOW_DAYS = { amazon: 30, walmart: 90, target: 90, bestbuy: 15, apple: 14, nike: 60 };

// --- corroborated fallbacks (labelled, never presented as live) --------
// Each entry is the retailer's own published 2026 holiday policy as
// corroborated by independent reads on 2026-12-06 (see header comment).
// Used ONLY when the live page cannot be fetched or parsed.
const FALLBACKS = {
  amazon: {
    holiday_purchase_window: { start: "2026-11-01", end: "2026-12-31" },
    holiday_return_deadline: "2027-01-31",
    categories: [
      { category: "Apple-brand products", deadline: "2027-01-15", note: "Apple-brand products bought in the holiday window must be returned by Jan 15, 2027." },
    ],
    note: "Amazon blocks automated access to its help pages, so these are Amazon's announced 2026 holiday return dates as corroborated by independent reads (Amazon's seller announcement of Oct 16, 2026; TheStreet; BoxTrack), not a live scrape. Check the return-by date on the order itself — it is the one that counts.",
  },
  bestbuy: {
    holiday_purchase_window: { start: "2026-10-30", end: "2026-12-31" },
    holiday_return_deadline: "2027-01-15",
    categories: [
      { category: "My Best Buy Plus / Total members (purchases Oct 30 – Dec 3, 2026)", deadline: "2027-01-31", note: "Members get until Jan 31, 2027 on purchases made Oct 30 – Dec 3, 2026." },
      { category: "My Best Buy Plus / Total members (purchases Dec 4, 2026 or later)", window_days: 60, note: "Members get 60 days from purchase for purchases on or after Dec 4, 2026." },
      { category: "Activatable devices (cell phones, cellular tablets, mobile hotspots, cellular wearables)", window_days: 14, note: "Activatable devices keep 14 days (Verizon devices 30 days) and are excluded from the extension." },
      { category: "Holiday decorations (artificial trees, lights, decorations)", window_days: 15, note: "Holiday decorations are excluded from the extension and keep 15 days." },
    ],
    note: "Best Buy's holiday FAQ could not be fetched, so these are Best Buy's published 2026 holiday return dates (holiday FAQ, effective Nov 29, 2026) as corroborated by independent reads (pango.ai; returnclock.com; jkookshopping.com), not a live scrape. Verify the return-by date on the receipt or order.",
  },
  nike: {
    holiday_purchase_window: null,
    holiday_return_deadline: null,
    categories: null,
    note: "Nike publishes no US holiday return extension for 2026 — the standard 60-day window (from online delivery or store purchase) already covers holiday gifts, so there is no separate holiday deadline to report. A gift bought in a Nike store on Black Friday, Nov 27, 2026, can go back until Jan 26, 2027 under the standard 60 days.",
  },
};

function withStatus(deadline, today) {
  if (!deadline) return { status: null, days_left: null };
  const dl = daysLeft(deadline, today);
  return { status: dl < 0 ? "passed" : dl === 0 ? "today" : "open", days_left: dl };
}

async function checkRetailer(key, today) {
  const url = RETAILER_URLS[key];
  const fetchedAt = new Date().toISOString();
  const base = {
    retailer: key, name: RETAILER_NAMES[key], source_url: url, fetched_at: fetchedAt,
    confidence: "live", holiday_purchase_window: null, holiday_return_deadline: null,
    standard_window_days: STANDARD_WINDOW_DAYS[key], categories: null, note: "",
  };
  const r = await fetchText(url);
  if (!r.ok) {
    const fb = FALLBACKS[key];
    if (fb) {
      return { ...base, confidence: "fallback", as_of: FALLBACK_AS_OF,
        holiday_purchase_window: fb.holiday_purchase_window, holiday_return_deadline: fb.holiday_return_deadline,
        categories: fb.categories, note: fb.note, ...withStatus(fb.holiday_return_deadline, today) };
    }
    return { ...base, confidence: "unreachable", note: `Could not fetch ${RETAILER_NAMES[key]}'s returns help page (HTTP ${r.status || "connection failed"}); no return-deadline data available from this source.` };
  }
  const text = stripHtml(r.text);

  if (key === "amazon") {
    if (/access restricted|unauthorized AI agent/i.test(text)) {
      const fb = FALLBACKS.amazon;
      return { ...base, confidence: "fallback", as_of: FALLBACK_AS_OF,
        holiday_purchase_window: fb.holiday_purchase_window, holiday_return_deadline: fb.holiday_return_deadline,
        categories: fb.categories, note: fb.note, ...withStatus(fb.holiday_return_deadline, today) };
    }
    // If the page ever loads, look for the announced holiday window.
    const m = text.match(/purchased between (November) (\d{1,2}) and (December) (\d{1,2}), (\d{4})[^.]{0,200}?returned (?:until|through) (January) (\d{1,2}), (\d{4})/i);
    if (m) {
      const deadline = isoDate(m[6], m[7], m[8]);
      return { ...base,
        holiday_purchase_window: { start: isoDate(m[1], m[2], m[5]), end: isoDate(m[3], m[4], m[5]) },
        holiday_return_deadline: deadline,
        categories: [{ category: "Apple-brand products", deadline: "2027-01-15", note: "Apple-brand products bought in the holiday window must be returned by Jan 15, 2027." }],
        note: "Dates as stated on Amazon's returns help page.",
        ...withStatus(deadline, today) };
    }
    return { ...base, note: "Amazon's returns help page loaded but states no parseable 2026 holiday return deadline; check the return-by date on the order itself." };
  }

  if (key === "walmart") {
    const m = text.match(/from (October) (\d{1,2}), (\d{4}) through (December) (\d{1,2}), (\d{4}) qualify for an extended holiday return period through (January) (\d{1,2}), (\d{4})/i);
    if (m) {
      const deadline = isoDate(m[7], m[8], m[9]);
      return { ...base,
        holiday_purchase_window: { start: isoDate(m[1], m[2], m[3]), end: isoDate(m[4], m[5], m[6]) },
        holiday_return_deadline: deadline,
        note: "Most eligible items bought in the holiday window qualify for the extended return period; some exceptions apply (wireless phones, protection plans, major appliances, Dyson products, food and beverages, select seasonal and luxury goods) and Marketplace seller participation may vary.",
        ...withStatus(deadline, today) };
    }
    return { ...base, note: "Walmart's holiday return page loaded but states no parseable 2026 holiday return deadline." };
  }

  if (key === "target") {
    const win = text.match(/purchases made between Nov\. 1 and Dec\. 24, 2026/i);
    const elec = text.match(/Electronics & Entertainment items \(excluding Apple and Beats \): You'll have 30 days from Dec\. 26 to make a return\. Items must be returned by Jan\. 24, 2027/i);
    const apple = text.match(/Apple & Beats products and mobile phones \(unlocked or pre-paid\): You'll have 14 days from Dec\. 26 to make a return\. Items must be returned by Jan\. 8, 2027/i);
    if (win && (elec || apple)) {
      return { ...base,
        holiday_purchase_window: { start: "2026-11-01", end: "2026-12-24" },
        holiday_return_deadline: "2027-01-24",
        categories: [
          { category: "Electronics & entertainment (excluding Apple and Beats)", deadline: "2027-01-24", note: "30 days from Dec 26, 2026." },
          { category: "Apple & Beats products and mobile phones (unlocked or pre-paid)", deadline: "2027-01-08", note: "14 days from Dec 26, 2026." },
          { category: "Most Target Plus items (excluding seasonal holiday décor)", deadline: "2027-01-24", note: "30 days from Dec 26, 2026." },
        ],
        note: "The holiday return window begins Dec 26, 2026. For all other merchandise the normal Target return policy applies (90 days for most unopened items).",
        ...withStatus("2027-01-24", today) };
    }
    return { ...base, note: "Target's holiday information page loaded but states no parseable 2026 holiday return deadline." };
  }

  if (key === "bestbuy") {
    // If the FAQ ever loads, extract the stated extended window.
    const m = text.match(/Purchases made (October) (\d{1,2}), (\d{4}), through (December) (\d{1,2}), (\d{4}), have an extended return period through (January) (\d{1,2}), (\d{4})/i);
    if (m) {
      const deadline = isoDate(m[7], m[8], m[9]);
      return { ...base,
        holiday_purchase_window: { start: isoDate(m[1], m[2], m[3]), end: isoDate(m[4], m[5], m[6]) },
        holiday_return_deadline: deadline,
        categories: FALLBACKS.bestbuy.categories,
        note: "Dates as stated on Best Buy's holiday FAQ; member and exclusion rows are Best Buy's published 2026 holiday terms.",
        ...withStatus(deadline, today) };
    }
    const fb = FALLBACKS.bestbuy;
    return { ...base, confidence: "fallback", as_of: FALLBACK_AS_OF,
      holiday_purchase_window: fb.holiday_purchase_window, holiday_return_deadline: fb.holiday_return_deadline,
      categories: fb.categories, note: fb.note, ...withStatus(fb.holiday_return_deadline, today) };
  }

  if (key === "apple") {
    const m = text.match(/received between (November) (\d{1,2}), (\d{4}) and (December) (\d{1,2}), (\d{4}), may be returned through (January) (\d{1,2}), (\d{4})/i);
    if (m) {
      const deadline = isoDate(m[7], m[8], m[9]);
      return { ...base,
        holiday_purchase_window: { start: isoDate(m[1], m[2], m[3]), end: isoDate(m[4], m[5], m[6]) },
        holiday_return_deadline: deadline,
        note: "Eligible products received in the holiday window may be returned through the deadline above. iPhone purchases carrier-financed with T-Mobile or Verizon, and iPad purchases carrier-financed with Verizon, are not eligible and follow the standard return policy. Purchases made after Dec 25, 2026 follow the standard 14-day return policy.",
        ...withStatus(deadline, today) };
    }
    return { ...base, note: "Apple's returns page loaded but states no parseable 2026 holiday return deadline." };
  }

  if (key === "nike") {
    // The US returns page is a JS shell; its policy text is not in the
    // fetched HTML. Look for the 60-day rule anywhere in the text; if
    // absent, report the corroborated position: no US holiday extension.
    const m = text.match(/return or exchange within 60 days of an online order delivery or Nike store purchase/i);
    const fb = FALLBACKS.nike;
    if (m) {
      return { ...base, confidence: "live",
        holiday_purchase_window: null, holiday_return_deadline: null, categories: null,
        note: "Nike's US returns page states the standard 60-day return window and no holiday extension: return or exchange within 60 days of an online order delivery or Nike store purchase. A gift bought in a Nike store on Black Friday, Nov 27, 2026, can go back until " + addDays("2026-11-27", 60) + " under the standard 60 days.",
        status: null, days_left: null };
    }
    return { ...base, confidence: "fallback", as_of: FALLBACK_AS_OF,
      holiday_purchase_window: null, holiday_return_deadline: null, categories: null,
      note: fb.note + " A gift bought in a Nike store on Black Friday, Nov 27, 2026, can go back until " + addDays("2026-11-27", 60) + " under the standard 60 days.",
      status: null, days_left: null };
  }

  return { ...base, note: "No parseable 2026 holiday return deadline on this retailer's returns help page." };
}

// --- main ---------------------------------------------------------------
export async function checkHolidayReturnDeadline(input) {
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
  const today = todayIso();
  const rows = await Promise.all(retailers.map((k) => checkRetailer(k, today)));
  const deadlines = rows
    .filter((r) => r.holiday_return_deadline)
    .map((r) => ({ retailer: r.retailer, name: r.name, date: r.holiday_return_deadline, days_left: r.days_left, status: r.status }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    ok: true,
    checked_at: new Date().toISOString(),
    retailers: rows,
    summary: {
      earliest_deadline: deadlines[0] || null,
      latest_deadline: deadlines[deadlines.length - 1] || null,
      with_deadline: deadlines.length,
      without_deadline: rows.length - deadlines.length,
      open: deadlines.filter((d) => d.status === "open").length,
      passed: deadlines.filter((d) => d.status === "passed").length,
    },
    notes: [
      "Holiday return deadlines are fixed calendar dates per retailer, not days-from-purchase — the date that counts is the one printed for the item and purchase window. Gift recipients should check the return-by date on the order or receipt.",
      "Dates labelled confidence \"fallback\" are the retailer's own published 2026 holiday policy as corroborated by independent reads on 2026-12-06, not a live scrape; Amazon blocks automated access and Best Buy's pages are unreachable from the service's fetch path. Nike publishes no US holiday extension — its standard 60-day window is the rule.",
    ],
    input_source: inputSource,
  };
}

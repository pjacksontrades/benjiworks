// BenjiWorks Holiday Store Hours Check — service #24.
// POST /api/holiday-store-hours, $0.01 per call, x402 on Base mainnet.
// One call returns, for each requested retailer and date, whether the
// stores are open and the hours — live-scraped from each retailer's own
// published holiday-hours page where one exists.
//
// HONEST-LIMITS NOTE (verified 2026-12-06, before this service shipped):
// only four of the eight retailers publish a single national 2026
// holiday-hours page that a keyless fetch can parse — Walmart (corporate
// AskWalmart page), Target (corporate holiday fact sheet), Walgreens
// (corporate Holiday Hub) and Home Depot (corporate newsroom article,
// Mar 30, 2026). Costco publishes hours per warehouse, not one national
// page (its locator is JS-rendered with no holiday text in the HTML), so
// it reports the hours listed on Costco warehouse pages as checked
// Dec 2, 2026, labelled confidence "fallback" with as_of. Best Buy's
// holiday FAQ is unreachable from automated fetch (timeout, same as the
// Dec 6 Christmas-delivery audit), so it reports Best Buy's 2025-pattern
// hours as reported by multiple trackers, labelled fallback — NOT a
// confirmed 2026 publication. CVS has published no 2026 holiday hours as
// of Dec 6 (its site 403s automated fetch) and Starbucks publishes no
// national schedule at all (hours are set per store), so both report
// open/hours null with a note saying so — never an invented hour.
// Keyless fetch, browser User-Agent, 10s timeout per source, parallel.

export const HOLIDAY_HOURS_PRICE_USD = 0.01;
export const DEFAULT_RETAILERS = ["walmart", "target", "bestbuy", "costco"];
export const DEFAULT_DATES = ["2026-12-25", "2027-01-01"];
export const ALL_RETAILERS = ["walmart", "target", "bestbuy", "costco", "cvs", "walgreens", "starbucks", "home-depot"];
export const ALL_DATES = ["2026-12-24", "2026-12-25", "2026-12-31", "2027-01-01"];
export const DATE_LABELS = {
  "2026-12-24": "Christmas Eve",
  "2026-12-25": "Christmas Day",
  "2026-12-31": "New Year's Eve",
  "2027-01-01": "New Year's Day",
};

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const FETCH_TIMEOUT_MS = 10000;
const FALLBACK_AS_OF = "2026-12-06";

// --- helpers ------------------------------------------------------------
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
    .replace(/&#x27;/gi, "'")
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&ndash;/gi, "–")
    .replace(/&mdash;/gi, "—")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
}
// Normalise abbreviations so sentence ends are findable: "Dec. 24" and
// "6 p.m." must not read as sentence boundaries.
function normalizeText(text) {
  return text
    .replace(/\b(Dec|Jan|Nov|Feb|Sept?|Oct|Aug)\./g, "$1")
    .replace(/\ba\.m\./gi, "am")
    .replace(/\bp\.m\./gi, "pm")
    .replace(/’/g, "'");
}
function normTime(t) {
  const m = t.trim().replace(/\./g, "").match(/(\d{1,2})(?::(\d{2}))?\s*([ap])m?/i);
  if (!m) return t.trim();
  const h = Number(m[1]);
  const min = m[2] || "00";
  const ap = m[3].toUpperCase() === "A" ? "AM" : "PM";
  return `${h}:${min} ${ap}`;
}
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

// Classify a text segment into {open, hours} — or null if it states
// nothing recognisable about hours. Order matters: "closed" beats
// "close at", and a time range beats both.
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

// Segment of `text` starting at index `from` (where `label` occurs),
// cut at the next holiday label or at `cap` chars — whichever comes
// first. `labels` are the four DATE_LABELS values.
function segmentToNextLabel(text, label, from, labels, cap) {
  let end = from + (cap || 250);
  for (const other of labels) {
    if (other === label) continue;
    const idx = text.toLowerCase().indexOf(other.toLowerCase(), from + label.length);
    if (idx >= 0 && idx < end) end = idx;
  }
  return text.slice(from, end);
}
// Segment from index `from` to the end of its sentence (first ". "
// after the label). Used when a statement covers two dates in one
// sentence (Walgreens: "Christmas Eve & Christmas Day: ... regular
// hours").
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
    // A label can appear first in a question or header ("Is Target open
    // on ... Christmas Eve, Christmas Day ...?") where no hours follow —
    // try EVERY occurrence and take the first one whose segment states
    // hours. Occurrences whose next 60 characters contain "?" are the
    // question itself, not a statement — skip them, or the sentence-end
    // segment spans the whole answer list and misclassifies (Target Dec
    // 24 read as closed from the Thanksgiving line; Dec 31 / Jan 1 never
    // matched at all until HTML entities like &#x27; / &rsquo; were
    // decoded in stripHtml).
    let found = null;
    const re = new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    let m;
    while ((m = re.exec(text)) !== null && !found) {
      const from = m.index;
      // The "?" in Target's question ("... Christmas Eve, Christmas Day,
      // New Year's Eve and New Year's Day?") sits 65 chars after the
      // first "Christmas Eve" — a 60-char window missed it.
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

// --- sources ------------------------------------------------------------
const RETAILER_URLS = {
  walmart: "https://corporate.walmart.com/askwalmart/what-are-walmarts-holiday-2026-store-hours",
  target: "https://corporate.target.com/press/fact-sheet/2026/11/holiday-shopping-information",
  bestbuy: "https://www.bestbuy.com/site/help-topics/best-buy-holiday-faqs/pcmcat748300621076.c?id=pcmcat748300621076",
  costco: "https://www.costco.com/warehouse-locations",
  cvs: "https://www.cvs.com/content/holiday-hours",
  walgreens: "https://corporate.walgreens.com/holiday-hub/",
  starbucks: "https://www.starbucks.com/store-locator",
  "home-depot": "https://corporate.homedepot.com/news/company/store-holiday-hours-home-depot",
};
const RETAILER_NAMES = {
  walmart: "Walmart", target: "Target", bestbuy: "Best Buy", costco: "Costco",
  cvs: "CVS", walgreens: "Walgreens", starbucks: "Starbucks", "home-depot": "Home Depot",
};
// Costco: hours listed on Costco warehouse pages as checked Dec 2, 2026
// (Seattle, San Francisco, Mesa), corroborated by DealNews, Club Food
// Court, The Oklahoman and HoursChecker. NOT a confirmed 2026 national
// publication — Costco publishes hours per warehouse, not one page.
const COSTCO_FALLBACK = {
  "2026-12-24": { open: true, hours: "10:00 AM – 5:00 PM" },
  "2026-12-25": { open: false, hours: null },
  "2026-12-31": { open: true, hours: "10:00 AM – 6:00 PM" },
  "2027-01-01": { open: false, hours: null },
};
// Best Buy: 2025-pattern hours as reported by multiple trackers
// (WhatStoresAreOpen, WhatHours, StoreHolidayHours). NOT a confirmed
// 2026 publication — Best Buy had posted no December 2026 store hours
// as of Dec 3, 2026.
const BESTBUY_FALLBACK = {
  "2026-12-24": { open: true, hours: "8:00 AM – 7:00 PM" },
  "2026-12-25": { open: false, hours: null },
  "2026-12-31": { open: true, hours: "10:00 AM – 7:00 PM" },
  "2027-01-01": { open: true, hours: "10:00 AM – 8:00 PM" },
};

async function checkRetailer(key, dates) {
  const url = RETAILER_URLS[key];
  const fetchedAt = new Date().toISOString();
  const base = { retailer: key, name: RETAILER_NAMES[key], source_url: url, fetched_at: fetchedAt, confidence: "live", hours: null };
  const fallback = (table, note) => ({
    ...base, confidence: "fallback", as_of: FALLBACK_AS_OF,
    hours: dates.map((d) => ({ date: d, label: DATE_LABELS[d], open: table[d].open, hours: table[d].hours })),
    note,
  });
  const unpublished = (note) => ({
    ...base, confidence: "unpublished",
    hours: dates.map((d) => ({ date: d, label: DATE_LABELS[d], open: null, hours: null })),
    note,
  });

  const r = await fetchText(url);
  if (!r.ok) {
    if (key === "costco") return fallback(COSTCO_FALLBACK, "Costco's warehouse locator could not be fetched, so these are the hours listed on Costco warehouse pages as checked Dec 2, 2026 — Costco publishes holiday hours per warehouse, not one national page. Executive members enter an hour earlier; hours vary by warehouse, so check yours.");
    if (key === "bestbuy") return fallback(BESTBUY_FALLBACK, "Best Buy's holiday FAQ could not be fetched, so these are Best Buy's 2025-pattern hours as reported by multiple trackers — NOT a confirmed 2026 publication. Verify with the Best Buy store locator.");
    if (key === "cvs") return unpublished("CVS has published no 2026 holiday hours as of Dec 6, 2026, and its site denies automated fetch. In 2025 CVS stores were open on Christmas Day with hours varying by location (most 10 a.m.–8 p.m.; most pharmacy counters closed). Check the CVS store locator.");
    return { ...base, confidence: "unreachable", hours: dates.map((d) => ({ date: d, label: DATE_LABELS[d], open: null, hours: null })), note: `Could not fetch ${RETAILER_NAMES[key]}'s holiday-hours page (HTTP ${r.status || "connection failed"}); no hours data available from this source.` };
  }
  const text = normalizeText(stripHtml(r.text));
  // Live parse only counts if the page actually states holiday hours.
  const hasHolidayText = /christmas eve|christmas day|new year/i.test(text);
  if (!hasHolidayText) {
    if (key === "costco") return fallback(COSTCO_FALLBACK, "Costco's warehouse locator loads hours per warehouse in JavaScript and states no holiday hours in the fetched page, so these are the hours listed on Costco warehouse pages as checked Dec 2, 2026 — Costco publishes holiday hours per warehouse, not one national page. Executive members enter an hour earlier; hours vary by warehouse, so check yours.");
    if (key === "bestbuy") return fallback(BESTBUY_FALLBACK, "Best Buy's holiday FAQ loaded but states no parseable 2026 hours, so these are Best Buy's 2025-pattern hours as reported by multiple trackers — NOT a confirmed 2026 publication. Verify with the Best Buy store locator.");
    if (key === "starbucks") return unpublished("Starbucks publishes no national holiday-hours schedule — hours are set per store. Most company-operated cafes are closed Christmas Day (some airport and hospital locations stay open); most are open Christmas Eve with an early close. Check the Starbucks app or store locator for your store.");
    return { ...base, confidence: "unreachable", hours: dates.map((d) => ({ date: d, label: DATE_LABELS[d], open: null, hours: null })), note: `${RETAILER_NAMES[key]}'s page loaded but states no holiday hours.` };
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

// --- main ---------------------------------------------------------------
export async function checkHolidayHours(input) {
  const body = input && typeof input === "object" ? input : {};
  let retailers = body.retailers;
  let inputSource = "request";
  if (retailers === undefined) {
    retailers = [...DEFAULT_RETAILERS];
    inputSource = "defaults (no retailers supplied with the paid request — ran on the default retailer set)";
  }
  if (!Array.isArray(retailers) || retailers.length === 0) {
    return { ok: false, error: "retailers must be a non-empty array, subset of [walmart, target, bestbuy, costco, cvs, walgreens, starbucks, home-depot]" };
  }
  const bad = retailers.filter((x) => typeof x !== "string" || !ALL_RETAILERS.includes(x.toLowerCase()));
  if (bad.length) {
    return { ok: false, error: `unknown retailer(s): ${bad.join(", ")} — use a subset of [walmart, target, bestbuy, costco, cvs, walgreens, starbucks, home-depot]` };
  }
  retailers = [...new Set(retailers.map((x) => x.toLowerCase()))];
  let dates = body.dates;
  if (dates === undefined) {
    dates = [...DEFAULT_DATES];
    if (inputSource === "request") inputSource = "defaults (no dates supplied — ran for Christmas Day 2026 and New Year's Day 2027)";
  }
  if (!Array.isArray(dates) || dates.length === 0) {
    return { ok: false, error: "dates must be a non-empty array, subset of [2026-12-24, 2026-12-25, 2026-12-31, 2027-01-01]" };
  }
  const badDates = dates.filter((x) => typeof x !== "string" || !ALL_DATES.includes(x));
  if (badDates.length) {
    return { ok: false, error: `unknown date(s): ${badDates.join(", ")} — use a subset of [2026-12-24, 2026-12-25, 2026-12-31, 2027-01-01]` };
  }
  dates = [...new Set(dates)];
  const retailerRows = await Promise.all(retailers.map((k) => checkRetailer(k, dates)));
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
  return {
    ok: true,
    dates,
    checked_at: new Date().toISOString(),
    retailers: retailerRows,
    summary: { per_date: perDateNamed },
    notes: [
      "Hours are each retailer's own published holiday schedule for 2026–27, live-scraped where the retailer publishes one national page (Walmart, Target, Walgreens, Home Depot). Costco and Best Buy entries are labelled fallback (see each entry's note); CVS and Starbucks publish no national 2026 schedule, so their entries say so instead of inventing hours.",
      "Hours may vary by location — the store locator or app for your specific store is the final word.",
    ],
    input_source: inputSource,
  };
}

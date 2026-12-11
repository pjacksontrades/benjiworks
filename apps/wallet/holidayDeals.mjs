// BenjiWorks Holiday Deals Feed — service #18.
// POST /api/holiday-deals, $0.01 per call, x402 on Base mainnet.
// One call returns today's hottest holiday deals with real prices:
//   (1) with a query — Slickdeals community deal search (public RSS),
//       the same feed shoppers watch for price drops on a specific item;
//   (2) without a query — the DealNews hottest-deals frontpage (public
//       RSS, structured price + retailer per item).
// Fallbacks: if the primary feed fails or returns nothing usable, the
// other public feed is tried (DealNews filtered by the query tokens, or
// Slickdeals q=christmas for the frontpage). If both fail the call
// errors — a deal or a price is NEVER invented.
//
// HONEST-LIMITS NOTE (verified 2026-12-06, before this service shipped):
// both feeds were fetched live from this VM and returned real deals with
// real prices the same morning (Slickdeals RSS search: 25 items per
// query — airpods, christmas, tv, laptop all 25/25; DealNews hotness
// RSS: 48 items with a structured <dealnews:price> + <dealnews:retailer>
// per item). Prices come from the feeds themselves: DealNews carries an
// authoritative price tag; Slickdeals prices are parsed from the deal
// title, where the community posts them ("$149 @Amazon"). A merchant is
// reported only when the feed names one (@Merchant, "at Merchant",
// "From Merchant", or the Slickdeals store slug). discount_pct is
// computed ONLY when the title states an original price ("was $X");
// most deals carry no stated original, so discount_pct is null and the
// min_discount_pct filter matches only deals with a known discount.
// Reddit's deals JSON is 403 from datacenter IPs and Brad's Deals has
// no working RSS — both were tested and are not sources. Amazon/Walmart
// product pages are bot-blocked (see service #16, gift-price engine) —
// this service never fetches retailer product pages, only the two public
// deal feeds, so it does not depend on unblocking them.
// Keyless fetch, browser User-Agent, 10s timeout per feed.

export const HOLIDAY_DEALS_PRICE_USD = 0.01;
export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 20;

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const FETCH_TIMEOUT_MS = 10000;
const SLICKDEALS_SEARCH_URL = (q) => `https://slickdeals.net/newsearch.php?firstonly=1&q=${encodeURIComponent(q)}&rss=1`;
const DEALNEWS_HOTNESS_URL = "https://www.dealnews.com/?rss=1&sort=hotness";

// --- fetch helpers ------------------------------------------------------
async function fetchText(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { "User-Agent": UA, Accept: "application/rss+xml,application/xml,text/xml,*/*" } });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } catch (e) {
    return { ok: false, status: 0, text: "", error: e && e.name === "AbortError" ? "timeout" : String((e && e.message) || e) };
  } finally {
    clearTimeout(t);
  }
}

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ");
}
function cleanText(s) {
  return decodeEntities(s || "")
    .replace(/<!\[CDATA\[/g, "").replace(/\]\]>/g, "")
    .replace(/\s+/g, " ").trim();
}
function toIso(pubDate) {
  if (!pubDate) return null;
  const d = new Date(pubDate.trim());
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// --- title parsing (Slickdeals titles carry the price) ------------------
// "Apple AirPods Pro 3 ... $149 @Amazon" -> price 149, merchant Amazon.
// "YMMV AirPods Max 2 - Blue $399 at Walmart" -> 399, Walmart.
// "Apple AirPods 4 ... For $89 Shipped From Walmart!" -> 89, Walmart.
// "4 for $9.99 ($2.50 each) at Michaels" -> 9.99, Michaels (first price).
// "Save $50 on X $149 @Amazon" -> 149 (a "Save $N" amount is not a price).
function parseDealTitle(title, slug) {
  let merchant = null;
  let m = title.match(/\s@\s*([A-Za-z][\w&.'-]*)/);
  if (m) merchant = m[1];
  if (!merchant) {
    m = title.match(/\s+at\s+([A-Z][\w&.'-]*(?:\s+[A-Z][\w&.'-]*)?)\s*$/);
    if (m) merchant = m[1].trim();
  }
  if (!merchant) {
    m = title.match(/\b[Ff]rom\s+([A-Z][\w&.'-]*)/);
    if (m) merchant = m[1];
  }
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
  if (om) {
    originalPrice = parseFloat(om[1].replace(/,/g, ""));
  } else if (price !== null) {
    const offm = title.match(/\(\$([\d,]+(?:\.\d{1,2})?)\s+off\)/i);
    if (offm) originalPrice = Math.round((price + parseFloat(offm[1].replace(/,/g, ""))) * 100) / 100;
  }
  let discountPct = null;
  if (originalPrice !== null && price !== null && originalPrice > price) {
    discountPct = Math.round((1 - price / originalPrice) * 100);
    if (discountPct < 0) discountPct = 0;
    if (discountPct > 99) discountPct = 99;
  }
  return { price, merchant, originalPrice, discountPct };
}

// --- RSS parsing (regex — tolerant of a feed truncated mid-item) ---------
function parseSlickdeals(xml) {
  const deals = [];
  for (const block of xml.match(/<item>([\s\S]*?)<\/item>/g) || []) {
    const title = cleanText((block.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "");
    const link = cleanText((block.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || "");
    const pubDate = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || "";
    const slug = (block.match(/data-store-slug="([^"]+)"/) || [])[1] || null;
    if (!title || !link) continue;
    const parsed = parseDealTitle(title, slug);
    if (parsed.price === null) continue; // no price in the title = not a priced deal
    deals.push({
      title,
      price: parsed.price,
      ...(parsed.originalPrice !== null ? { original_price: parsed.originalPrice } : {}),
      ...(parsed.discountPct !== null ? { discount_pct: parsed.discountPct } : {}),
      merchant: parsed.merchant,
      url: link,
      posted_at: toIso(pubDate),
    });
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
    const expires = cleanText((block.match(/<dealnews:expires>([\s\S]*?)<\/dealnews:expires>/) || [])[1] || "");
    if (!title || !link) continue;
    const price = priceTag ? parseFloat(priceTag) : null;
    if (price === null || Number.isNaN(price)) continue; // no structured price = skip
    const parsed = parseDealTitle(title, null); // original price only, if the title states one
    deals.push({
      title,
      price,
      ...(parsed.originalPrice !== null ? { original_price: parsed.originalPrice } : {}),
      ...(parsed.discountPct !== null ? { discount_pct: parsed.discountPct } : {}),
      merchant: retailer || parsed.merchant,
      url: link,
      posted_at: toIso(pubDate),
      ...(expires ? { expires } : {}),
    });
  }
  return deals;
}

function dedupe(deals) {
  const seen = new Set();
  return deals.filter((d) => {
    const key = `${d.title.toLowerCase()}|${d.price}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// --- main entry ---------------------------------------------------------
export async function checkHolidayDeals(input) {
  const body = input && typeof input === "object" ? input : {};
  let query = body.query;
  let inputSource = "request";
  if (query === undefined || query === null) {
    query = null;
    inputSource = "defaults (no query supplied with the paid request — ran on today's hottest deals frontpage)";
  } else if (typeof query !== "string" || !query.trim() || query.trim().length > 100) {
    return { ok: false, http: 400, error: "query must be a short search string (1-100 characters)" };
  } else {
    query = query.trim();
  }

  let limit = body.limit === undefined || body.limit === null ? DEFAULT_LIMIT : Number(body.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return { ok: false, http: 400, error: `limit must be an integer from 1 to ${MAX_LIMIT}` };
  }
  let minDiscount = null;
  if (body.min_discount_pct !== undefined && body.min_discount_pct !== null) {
    minDiscount = Number(body.min_discount_pct);
    if (Number.isNaN(minDiscount) || minDiscount < 0 || minDiscount > 90) {
      return { ok: false, http: 400, error: "min_discount_pct must be a number from 0 to 90" };
    }
  }

  const fetchedAt = new Date().toISOString();
  let source = null;
  let sourceUrl = null;
  let deals = [];
  const errors = [];

  if (query) {
    // Primary: Slickdeals search RSS for the query.
    const r1 = await fetchText(SLICKDEALS_SEARCH_URL(query));
    if (r1.ok) {
      const parsed = dedupe(parseSlickdeals(r1.text));
      if (parsed.length > 0) {
        source = "slickdeals-search";
        sourceUrl = SLICKDEALS_SEARCH_URL(query);
        deals = parsed;
      } else {
        errors.push("slickdeals-search returned no priced deals");
      }
    } else {
      errors.push(`slickdeals-search fetch failed (status ${r1.status}${r1.error ? ": " + r1.error : ""})`);
    }
    // Fallback: DealNews hottest deals, filtered to the query tokens.
    if (!source) {
      const r2 = await fetchText(DEALNEWS_HOTNESS_URL);
      if (r2.ok) {
        const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
        const filtered = dedupe(parseDealNews(r2.text)).filter((d) =>
          tokens.every((t) => d.title.toLowerCase().includes(t)));
        if (filtered.length > 0) {
          source = "dealnews-hotness (query-filtered)";
          sourceUrl = DEALNEWS_HOTNESS_URL;
          deals = filtered;
        } else {
          errors.push("dealnews-hotness had no deals matching the query");
        }
      } else {
        errors.push(`dealnews-hotness fetch failed (status ${r2.status}${r2.error ? ": " + r2.error : ""})`);
      }
    }
  } else {
    // Primary: DealNews hottest-deals frontpage.
    const r1 = await fetchText(DEALNEWS_HOTNESS_URL);
    if (r1.ok) {
      const parsed = dedupe(parseDealNews(r1.text));
      if (parsed.length > 0) {
        source = "dealnews-hotness";
        sourceUrl = DEALNEWS_HOTNESS_URL;
        deals = parsed;
      } else {
        errors.push("dealnews-hotness returned no priced deals");
      }
    } else {
      errors.push(`dealnews-hotness fetch failed (status ${r1.status}${r1.error ? ": " + r1.error : ""})`);
    }
    // Fallback: Slickdeals Christmas search (seasonal frontpage proxy).
    if (!source) {
      const r2 = await fetchText(SLICKDEALS_SEARCH_URL("christmas"));
      if (r2.ok) {
        const parsed = dedupe(parseSlickdeals(r2.text));
        if (parsed.length > 0) {
          source = "slickdeals-christmas";
          sourceUrl = SLICKDEALS_SEARCH_URL("christmas");
          deals = parsed;
        } else {
          errors.push("slickdeals-christmas returned no priced deals");
        }
      } else {
        errors.push(`slickdeals-christmas fetch failed (status ${r2.status}${r2.error ? ": " + r2.error : ""})`);
      }
    }
  }

  if (!source) {
    return { ok: false, http: 502, error: `No deal feed returned usable deals right now: ${errors.join("; ")}` };
  }

  const found = deals.length;
  let filtered = deals;
  if (minDiscount !== null) {
    filtered = deals.filter((d) => d.discount_pct !== null && d.discount_pct !== undefined && d.discount_pct >= minDiscount);
  }
  const returned = filtered.slice(0, limit);
  return {
    ok: true,
    query,
    source,
    source_url: sourceUrl,
    fetched_at: fetchedAt,
    deals: returned,
    counts: {
      found,
      returned: returned.length,
      with_price: deals.filter((d) => d.price !== null && d.price !== undefined).length,
      with_discount: deals.filter((d) => d.discount_pct !== null && d.discount_pct !== undefined).length,
    },
    input_source: inputSource,
  };
}

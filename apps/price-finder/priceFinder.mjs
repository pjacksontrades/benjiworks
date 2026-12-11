// BenjiWorks x402 Price Finder — engine.
// One call searches the PUBLIC x402 directory APIs for listings matching
// a task, normalizes them, and ranks HONESTLY by price ascending.
// Our own services appear only where they genuinely rank by price —
// the directories already list them (HIVE402 lists all 23 BenjiWorks
// services; agent-tools lists some), so no special-casing is needed or
// wanted. Never invent a listing or a price.
//
// Sources verified live from this environment 2026-12-06 BEFORE building:
//  - HIVE402 catalog  GET https://hive402.scriptmasterlabs.com/api/public/catalog?q=<task>
//    200, server-side q filter, structured `price` (USD float), amountAtomic,
//    payTo, verified, payable. (Note: hive402.com is a DIFFERENT product
//    now — Buzz hive rooms. The directory lives at hive402.scriptmasterlabs.com.
//    `limit` param is ignored — the full filtered set comes back.)
//  - x402dash        GET https://api.x402dash.com/v1/endpoints?q=<task>&limit=25
//    200, server-side q filter, 15,228 total. NO structured price — the
//    price is parsed from the description text (flagged as such).
//  - Agent402 finder GET https://agent402.tools/api/find?q=<task>
//    200, structured priceUsd, route. Results are Agent402 first-party
//    tools on agent402.tools — the URL is origin + route path.
//  - agent-tools     GET https://agent-tools.cloud/api/v1/search?q=<task>&chain=base
//    200, structured price_min, url, name, description.
// NOT usable as free sources (verified, recorded honestly):
//  - x402scan public API (/api/x402/resources/search, /api/x402/resources)
//    returns HTTP 402 without an X-Payment micropayment (~$0.01-0.02).
//    This engine holds no wallet and makes no payments, so x402scan is
//    excluded and reported as such in every response.
//  - 402 Index: no public read/search API found (only /health + register).
//  - Coinbase CDP Bazaar + Circle discovery: no search param (q/search
//    ignored — the same first page comes back), so sampling their first
//    page and calling it "cheapest" would be dishonest. Excluded.
//  - x402dash /v1/search is itself a PAID x402 endpoint ($0.002/call) —
//    never called. The free /v1/endpoints list is used instead.
const UA = "BenjiWorks-PriceFinder/1.0 (+https://benjiworks.onrender.com)";
const DEFAULT_TASK = "email validation";
const MAX_RESULTS = 10;

// HIVE402's catalog endpoint is slow server-side (TTFB 3-7s measured
// 2026-12-06) and ignores limit/offset, so the full filtered set comes
// back every call. Timeouts bound the whole engine at ~8.5s; a slow
// source degrades to a reported failure, never a hung call.
const TIMEOUTS = { hive402: 8000, x402dash: 5000, agent402: 5000, "agent-tools": 5000 };

// Relevance gate: the directories do fuzzy matching (Agent402 and
// agent-tools return results for ANY query, even nonsense). A listing
// only counts as a match if at least one significant task word starts
// a word in its name/description/url. Without this, a nonsense task
// returns 25 "matches" — the directories' fuzz, not real matches.
const STOPWORDS = new Set(["the", "a", "an", "for", "and", "or", "of", "to", "in", "on", "with", "check", "find", "get", "best", "top", "cheapest", "price", "prices", "api", "service", "services", "app", "apps", "tool", "tools", "near", "me", "my", "free", "how", "do", "i", "is", "it", "this", "that"]);
function taskTokens(task) {
  const words = task.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  return words.length ? words : task.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
}
function isRelevant(tokens, r) {
  const hay = `${r.name || ""} ${r.description || ""} ${r.url || ""}`.toLowerCase();
  return tokens.some((t) => new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(hay));
}

// Price mentions in free text: prefer an amount tied to a per-call phrase,
// fall back to the first $ amount, and always flag it as parsed text.
const PRICE_PER_CALL_RE = /\$\s*(\d+(?:\.\d+)?)\s*(?:USDC)?\s*(?:per\s+(?:call|api\s+call|request|query)|\/\s*call)/i;
const PRICE_ANY_RE = /\$\s*(\d+(?:\.\d+)?)/;

export function parsePriceFromText(text) {
  if (!text || typeof text !== "string") return { price_usd: null, price_source: null };
  const perCall = text.match(PRICE_PER_CALL_RE);
  if (perCall) return { price_usd: Number(perCall[1]), price_source: "description-text" };
  const any = text.match(PRICE_ANY_RE);
  if (any) return { price_usd: Number(any[1]), price_source: "description-text-first-amount" };
  return { price_usd: null, price_source: null };
}

function normalizeUrl(u) {
  if (!u || typeof u !== "string") return null;
  try {
    const parsed = new URL(u.trim());
    return (parsed.origin + parsed.pathname).replace(/\/$/, "").toLowerCase();
  } catch {
    return u.trim().toLowerCase();
  }
}

async function fetchJson(url, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { "User-Agent": UA, Accept: "application/json" },
    });
    if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    return { ok: true, status: res.status, data: await res.json() };
  } catch (e) {
    return { ok: false, status: 0, error: e && e.name === "AbortError" ? "timeout" : String((e && e.message) || e) };
  } finally {
    clearTimeout(t);
  }
}

async function searchHive402(task) {
  const url = `https://hive402.scriptmasterlabs.com/api/public/catalog?q=${encodeURIComponent(task)}`;
  const r = await fetchJson(url, TIMEOUTS.hive402);
  if (!r.ok) return { source: "hive402", ok: false, error: r.error, results: [] };
  const items = Array.isArray(r.data && r.data.items) ? r.data.items : [];
  return {
    source: "hive402",
    ok: true,
    results: items
      .filter((it) => it && typeof it.resource === "string" && typeof it.price === "number")
      .map((it) => ({
        name: it.name || it.resource,
        url: it.resource,
        price_usd: it.price,
        payTo: it.payTo || null,
        description: (it.description || "").slice(0, 300),
        source: "hive402",
        verified: it.verified === true,
        payable: it.payable === true,
      })),
  };
}

async function searchX402dash(task) {
  const url = `https://api.x402dash.com/v1/endpoints?q=${encodeURIComponent(task)}&limit=25`;
  const r = await fetchJson(url, TIMEOUTS.x402dash);
  if (!r.ok) return { source: "x402dash", ok: false, error: r.error, results: [] };
  const items = Array.isArray(r.data && r.data.items) ? r.data.items : [];
  return {
    source: "x402dash",
    ok: true,
    results: items
      .filter((it) => it && typeof it.url === "string")
      .map((it) => {
        const parsed = parsePriceFromText(`${it.description || ""} ${it.ai_description || ""}`);
        return {
          name: it.display_name || it.name || it.url,
          url: it.url,
          price_usd: parsed.price_usd,
          payTo: null,
          description: (it.description || "").slice(0, 300),
          source: "x402dash",
          price_source: parsed.price_source,
        };
      }),
  };
}

async function searchAgent402(task) {
  const url = `https://agent402.tools/api/find?q=${encodeURIComponent(task)}`;
  const r = await fetchJson(url, TIMEOUTS.agent402);
  if (!r.ok) return { source: "agent402", ok: false, error: r.error, results: [] };
  const items = Array.isArray(r.data && r.data.results) ? r.data.results : [];
  return {
    source: "agent402",
    ok: true,
    results: items
      .filter((it) => it && typeof it.priceUsd === "number" && typeof it.route === "string")
      .map((it) => {
        const path = it.route.replace(/^(GET|POST|PUT|DELETE|PATCH)\s+/i, "").trim();
        return {
          name: it.name || it.slug || path,
          url: `https://agent402.tools${path.startsWith("/") ? path : `/${path}`}`,
          price_usd: it.priceUsd,
          payTo: null,
          description: `${it.name || ""} — ${it.route}`.slice(0, 300),
          source: "agent402",
        };
      }),
  };
}

async function searchAgentTools(task) {
  const url = `https://agent-tools.cloud/api/v1/search?q=${encodeURIComponent(task)}&chain=base`;
  const r = await fetchJson(url, TIMEOUTS["agent-tools"]);
  if (!r.ok) return { source: "agent-tools", ok: false, error: r.error, results: [] };
  const items = Array.isArray(r.data && r.data.services) ? r.data.services : [];
  return {
    source: "agent-tools",
    ok: true,
    results: items
      .filter((it) => it && typeof it.url === "string")
      .map((it) => ({
        name: it.name || it.url,
        url: it.url,
        price_usd: typeof it.price_min === "number" ? it.price_min : null,
        payTo: null,
        description: (it.description || "").slice(0, 300),
        source: "agent-tools",
      })),
  };
}

export function parsePriceFinderInput(body) {
  if (body === undefined || body === null) {
    return { task: DEFAULT_TASK, max_results: 5, input_source: `defaults (no input supplied with the paid request — ran on "${DEFAULT_TASK}")` };
  }
  if (typeof body !== "object" || Array.isArray(body)) {
    return { error: "body must be a JSON object { task, max_results? }" };
  }
  let { task, max_results } = body;
  let inputSource = "request";
  if (task === undefined) {
    task = DEFAULT_TASK;
    inputSource = `defaults (no task supplied with the paid request — ran on "${DEFAULT_TASK}")`;
  }
  if (typeof task !== "string" || task.trim().length === 0) {
    return { error: "task must be a non-empty string (max 200 chars)" };
  }
  task = task.trim();
  if (task.length > 200) return { error: "task must be at most 200 characters" };
  if (max_results === undefined) max_results = 5;
  if (!Number.isInteger(max_results) || max_results < 1 || max_results > MAX_RESULTS) {
    return { error: `max_results must be an integer 1-${MAX_RESULTS}` };
  }
  return { task, max_results, input_source: inputSource };
}

export async function findCheapest(task, maxResults) {
  const searchedAt = new Date().toISOString();
  const tokens = taskTokens(task);
  const settled = await Promise.allSettled([
    searchHive402(task),
    searchX402dash(task),
    searchAgent402(task),
    searchAgentTools(task),
  ]);
  const bySource = {};
  const merged = new Map(); // normalized URL -> entry (keeps lowest price, merges sources)
  for (const s of settled) {
    const v = s.status === "fulfilled" ? s.value : { source: "unknown", ok: false, error: String(s.reason), results: [] };
    if (!v.ok) {
      bySource[v.source] = { ok: false, count: 0, error: v.error };
      continue;
    }
    const relevant = v.results.filter((r) => isRelevant(tokens, r));
    bySource[v.source] = { ok: true, count: relevant.length, raw: v.results.length };
    for (const r of relevant) {
      const key = normalizeUrl(r.url);
      if (!key) continue;
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, { ...r, sources: [r.source] });
      } else {
        if (!existing.sources.includes(r.source)) existing.sources.push(r.source);
        if (r.price_usd !== null && (existing.price_usd === null || r.price_usd < existing.price_usd)) {
          existing.price_usd = r.price_usd;
          existing.payTo = existing.payTo || r.payTo;
          if (r.price_source) existing.price_source = r.price_source;
        }
      }
    }
  }
  const all = [...merged.values()];
  const priced = all.filter((r) => typeof r.price_usd === "number").sort((a, b) => a.price_usd - b.price_usd);
  const unpriced = all.filter((r) => typeof r.price_usd !== "number");
  const sourcesOk = Object.values(bySource).some((s) => s.ok);
  return {
    ok: sourcesOk,
    task,
    searched_at: searchedAt,
    results: priced.slice(0, maxResults),
    unpriced: unpriced.slice(0, 3),
    counts: { matched: all.length, priced: priced.length, unpriced: unpriced.length },
    sources: bySource,
    excluded_sources: {
      x402scan: "public read API requires a paid x402 micropayment — this service holds no wallet and makes no payments, so x402scan is not queried",
      "402-index": "no public read/search API found (only /health + register)",
      "cdp-bazaar": "discovery API has no search parameter — sampling its first page and calling it 'cheapest' would be dishonest",
      circle: "discovery API has no search parameter — same reason as cdp-bazaar",
    },
    note: priced.length === 0
      ? "No listings with a known price matched this task across the directories searched. Try a different task phrase."
      : "Ranked by price ascending across the directories searched. Prices are the listings' own stated prices; x402dash prices are parsed from description text and flagged price_source 'description-text'. A cheaper listing the directories do not index cannot appear here.",
  };
}

export const PRICE_USD = 0.005;
export { DEFAULT_TASK };

// x402 seller/price check — search the public CDP Bazaar discovery
// API (keyless, verified live 2026-12-12) for a domain, service, or
// keyword and summarise who sells it and at what price. The meta
// demand is proven: agents-trust's recommend/check shape did
// 23-26k paid calls (Dec 12 research).
const BAZAAR_SEARCH = "https://api.cdp.coinbase.com/platform/v2/x402/discovery/search";

export const PRICE_USD = 0.005;
export const DEFAULT_QUERY = "token price";

export async function sellerCheck(queryInput) {
  const query = typeof queryInput === "string" && queryInput.trim() ? queryInput.trim().slice(0, 120) : DEFAULT_QUERY;
  const url = `${BAZAAR_SEARCH}?query=${encodeURIComponent(query)}&limit=20`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  let data;
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: ctrl.signal });
    if (!res.ok) return { ok: false, error: `Bazaar discovery HTTP ${res.status}` };
    data = await res.json();
  } catch (e) {
    return { ok: false, error: `Bazaar discovery unreachable: ${e && e.message ? e.message : e}` };
  } finally {
    clearTimeout(t);
  }

  const resources = Array.isArray(data.resources) ? data.resources : Array.isArray(data.items) ? data.items : [];
  const matches = [];
  const pricesUsd = [];
  for (const r of resources) {
    const accepts = Array.isArray(r.accepts) ? r.accepts : [];
    const first = accepts[0] || {};
    const resourceUrl = r.resource || (first.extra && first.extra.resource) || null;
    const amount = first.amount !== undefined ? Number(first.amount) : null;
    // USDC has 6 decimals on Base and Solana; amount is atomic units.
    const priceUsd = amount !== null && Number.isFinite(amount) ? amount / 1e6 : null;
    if (priceUsd !== null) pricesUsd.push(priceUsd);
    matches.push({
      resource: resourceUrl,
      description: (r.description || "").slice(0, 200) || null,
      price_usd: priceUsd,
      network: first.network || null,
      pay_to: first.payTo || null,
      accepts_count: accepts.length,
    });
  }
  pricesUsd.sort((a, b) => a - b);
  const median = pricesUsd.length
    ? pricesUsd.length % 2
      ? pricesUsd[(pricesUsd.length - 1) / 2]
      : (pricesUsd[pricesUsd.length / 2 - 1] + pricesUsd[pricesUsd.length / 2]) / 2
    : null;

  return {
    ok: true,
    query,
    source: "CDP Bazaar discovery (api.cdp.coinbase.com)",
    partial_results: Boolean(data.partialResults),
    matches_found: matches.length,
    price_summary_usd: pricesUsd.length
      ? { min: pricesUsd[0], median, max: pricesUsd[pricesUsd.length - 1], priced: pricesUsd.length }
      : null,
    matches: matches.slice(0, 25),
    read_at: new Date().toISOString(),
  };
}

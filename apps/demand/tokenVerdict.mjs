// Token verdict (lite) — one-call buy/avoid read for a Base token:
// verified source (Sourcify v2, keyless), DEX liquidity (DexScreener,
// keyless), plus the existing on-chain risk probes (mint/pause,
// holder concentration, LP lock, transfer probe) from tokenRisk.
// Substrates verified live 2026-12-12. Blockscout holders API is
// dead (connection fails) — not used.
import { checkTokenRisk, WELL_KNOWN, DEFAULT_TOKEN } from "../base-pairs/tokenRisk.mjs";

export const PRICE_USD = 0.01;
export { DEFAULT_TOKEN };

const isAddress = (s) => /^0x[0-9a-fA-F]{40}$/.test(s || "");

async function getJson(url, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export async function tokenVerdict(tokenInput) {
  const raw = typeof tokenInput === "string" ? tokenInput.trim() : "";
  const known = WELL_KNOWN[raw.toUpperCase()];
  const address = known ? known.address : raw;
  if (!isAddress(address)) {
    return { ok: false, error: "token must be a Base contract address (0x...) or a well-known symbol (USDC, WETH, AERO, DEGEN, BRETT)" };
  }

  const [risk, sourcify, dex] = await Promise.all([
    checkTokenRisk(address).catch((e) => ({ ok: false, error: String(e && e.message ? e.message : e) })),
    getJson(`https://sourcify.dev/server/v2/contract/8453/${address}`),
    getJson(`https://api.dexscreener.com/latest/dex/tokens/${address}`),
  ]);

  const verifiedSource = sourcify && sourcify.match
    ? { verified: true, match: sourcify.match, verified_at: sourcify.verifiedAt || null, source: "sourcify" }
    : { verified: false, source: "sourcify", note: "no Sourcify match for this contract on Base" };

  let liquidity = { source: "dexscreener", pairs: 0, total_liquidity_usd: null, top_pair: null };
  if (dex && Array.isArray(dex.pairs)) {
    const basePairs = dex.pairs.filter((p) => p.chainId === "base");
    const total = basePairs.reduce((sum, p) => sum + (p.liquidity && p.liquidity.usd ? p.liquidity.usd : 0), 0);
    const top = basePairs.slice().sort((a, b) => ((b.liquidity?.usd || 0) - (a.liquidity?.usd || 0)))[0];
    liquidity = {
      source: "dexscreener",
      pairs: basePairs.length,
      total_liquidity_usd: Math.round(total * 100) / 100,
      top_pair: top
        ? { dex: top.dexId, pair_address: top.pairAddress, liquidity_usd: top.liquidity?.usd ?? null, price_usd: top.priceUsd ?? null, volume_h24_usd: top.volume?.h24 ?? null }
        : null,
    };
  }

  // Verdict: start from the risk score, adjust for source verification
  // and real DEX liquidity. Every adjustment is itemised.
  const adjustments = [];
  let score = risk && risk.ok && typeof risk.score === "number" ? risk.score : null;
  if (score !== null) {
    if (!verifiedSource.verified) { score -= 15; adjustments.push("source not verified on Sourcify: -15"); }
    if (liquidity.total_liquidity_usd === null || liquidity.total_liquidity_usd < 1000) {
      score -= 20; adjustments.push("DEX liquidity under $1,000 (or none found): -20");
    } else if (liquidity.total_liquidity_usd < 10000) {
      score -= 10; adjustments.push("DEX liquidity under $10,000: -10");
    }
    score = Math.max(0, Math.min(100, score));
  }
  const verdict = score === null ? "UNKNOWN" : score >= 75 ? "LOW RISK" : score >= 50 ? "CAUTION" : score >= 25 ? "HIGH RISK" : "AVOID";

  return {
    ok: true,
    token: address,
    symbol: known ? raw.toUpperCase() : (risk && risk.symbol) || null,
    verdict,
    score,
    verified_source: verifiedSource,
    liquidity,
    risk_probes: risk && risk.ok
      ? { score: risk.score, verdict: risk.verdict, findings: risk.findings || [] }
      : { error: (risk && risk.error) || "risk probes unavailable" },
    adjustments,
    note: "Reports what public chain/market data shows; not financial advice, no safety promised.",
    read_at: new Date().toISOString(),
  };
}

// Base token price — live USD prices for Base tokens, x402 service #13.
// Primary source: CoinGecko free API (no key). Hard constraint learned
// live 2026-11-29: the free tier's simple/token_price endpoint allows
// only ONE contract address per request (error_code 10012 for 2+), so
// every token costs one CoinGecko call. Free tier is ~5-15 calls/min —
// fine at low volume; a 10-token batch uses ~10 of the minute budget.
// Fallback: Uniswap V3 slot0 (getPool + slot0 sqrtPriceX96) priced
// against WETH, with WETH/USD from the V3 WETH/USDC pool — fully
// on-chain, no CoinGecko needed. V2 was the original fallback plan
// and is DEAD on Base: the V2 factory (0x5C69...A6f, code present)
// returns address(0) for getPair(WETH, USDC) on both public RPCs —
// there is no V2 WETH/USDC pair, and no V2 pair for DEGEN/WETH
// either. Base liquidity lives on V3. Do not "fix" this back to V2.
//
// Address traps found live (do not relearn):
// - WETH on Base is 0x4200000000000000000000000000000000000006, NOT
//   ...0042. ...0042 is an uninitialized proxy (eth_call reverts
//   "Proxy: implementation not initialized") and CoinGecko says
//   "coin not found" for it. ...0006 verified: symbol() = "WETH",
//   CoinGecko $1669.35.
// - BRETT on Base is 0x532f27101965dd16442E59d40670FaF5eBB142E4
//   (verified: symbol() = "BRETT", CoinGecko $0.00302405). A similar
//   looking address (...164c26459d1e0f44fa797a7d4) is not a token.
// - CoinGecko coin id "brett" is a DIFFERENT coin ($0.00007565) than
//   Base BRETT by contract ($0.00302405). Never price by coin id when
//   a contract address exists — always price by contract.
// - USDC 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913, AERO
//   0x940181a94A35A4569E4529A3CDFB74e38FD98631, DEGEN
//   0x4ed4E862860Bed51A9570b96d89aF5E1B0Efefed — all verified live
//   (CoinGecko price + on-chain symbol) 2026-11-29.
// Stdlib Node only (fetch + BigInt). Same RPC failover pattern as the
// pair tracker / whale watcher.
const RPCS = ["https://mainnet.base.org", "https://base.publicnode.com"];
const V3_FACTORY = "0x33128a8fC17869897dcE68Ed026d694621f6FDfD"; // verified from developers.uniswap.org
const TIME_BUDGET_MS = 45000;
const CALL_TIMEOUT_MS = 15000;
const CG_DELAY_MS = 1200; // pace CoinGecko calls under the free-tier limit

export const MAX_TOKENS = 10;
export const DEFAULT_TOKENS = ["USDC", "WETH"];
export const PRICE_USD = 0.002;

export const WELL_KNOWN = {
  USDC: { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
  WETH: { address: "0x4200000000000000000000000000000000000006", decimals: 18 },
  AERO: { address: "0x940181a94A35A4569E4529A3CDFB74e38FD98631", decimals: 18 },
  DEGEN: { address: "0x4ed4E862860Bed51A9570b96d89aF5E1B0Efefed", decimals: 18 },
  BRETT: { address: "0x532f27101965dd16442E59d40670FaF5eBB142E4", decimals: 18 },
};
const ADDRESS_TO_SYMBOL = {};
for (const [sym, info] of Object.entries(WELL_KNOWN)) {
  ADDRESS_TO_SYMBOL[info.address.toLowerCase()] = sym;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isAddress = (s) => /^0x[0-9a-fA-F]{40}$/.test(s || "");

async function fetchJson(url, timeoutMs = CALL_TIMEOUT_MS, headers = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "benjiworks-base-token-price/1.0", ...headers },
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON */ }
    return { status: res.status, json, text: text.slice(0, 400) };
  } finally {
    clearTimeout(t);
  }
}

// JSON-RPC POST with retry + failover (same pattern as whaleWatcher.mjs).
async function rpcPost(method, params) {
  let lastErr = null;
  for (const rpc of RPCS) {
    for (let a = 0; a < 2; a++) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), CALL_TIMEOUT_MS);
      try {
        const res = await fetch(rpc, {
          method: "POST",
          headers: { "Content-Type": "application/json", "User-Agent": "benjiworks-base-token-price/1.0" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: ctrl.signal,
        });
        const out = await res.json();
        if (out.error) throw new Error(out.error.message || JSON.stringify(out.error));
        return out.result;
      } catch (e) {
        lastErr = e;
        await sleep(300 * (a + 1));
      } finally {
        clearTimeout(t);
      }
    }
  }
  throw lastErr || new Error("all RPCs failed");
}

function decodeAbiString(hex) {
  if (!hex || typeof hex !== "string") return null;
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  // Dynamic string: 32B offset + 32B length + data.
  if (clean.length >= 130) {
    const len = parseInt(clean.slice(64, 128), 16);
    if (Number.isFinite(len) && len > 0 && len <= 64) {
      try { return Buffer.from(clean.slice(128, 128 + len * 2), "hex").toString("utf8").replace(/\0+$/, ""); } catch { /* fall through */ }
    }
  }
  // bytes32 (e.g. WETH symbol): ASCII bytes, NUL-padded.
  if (clean.length === 64) {
    try {
      const s = Buffer.from(clean, "hex").toString("utf8").replace(/\0+$/, "");
      if (/^[ -~]+$/.test(s) && s.length > 0) return s;
    } catch { /* no */ }
  }
  return null;
}

async function tokenMeta(address) {
  // symbol() 0x95d89b41, decimals() 0x313ce567
  let symbol = ADDRESS_TO_SYMBOL[address.toLowerCase()] || null;
  let decimals = null;
  const known = WELL_KNOWN[symbol || ""];
  if (known) decimals = known.decimals;
  try {
    const symHex = await rpcPost("eth_call", [{ to: address, data: "0x95d89b41" }, "latest"]);
    const decoded = decodeAbiString(symHex);
    if (decoded) symbol = decoded;
  } catch { /* keep map value / null */ }
  if (decimals === null) {
    try {
      const decHex = await rpcPost("eth_call", [{ to: address, data: "0x313ce567" }, "latest"]);
      if (decHex) decimals = parseInt(decHex, 16);
    } catch { /* keep null */ }
  }
  return { symbol, decimals };
}

// CoinGecko free tier: ONE contract address per request.
async function cgPriceByContract(address) {
  const url = `https://api.coingecko.com/api/v3/simple/token_price/base?contract_addresses=${address.toLowerCase()}&vs_currencies=usd&include_24hr_change=true`;
  const { status, json } = await fetchJson(url, 15000);
  if (status === 429) return { error: "coingecko_rate_limited" };
  if (status !== 200 || !json) return { error: `coingecko_http_${status}` };
  const row = json[address.toLowerCase()];
  if (!row || typeof row.usd !== "number") return { error: "not_listed" };
  return {
    price_usd: row.usd,
    price_change_24h_pct: typeof row.usd_24h_change === "number" ? row.usd_24h_change : null,
    source: "coingecko",
  };
}

function padAddress(addr) {
  return "000000000000000000000000" + addr.toLowerCase().slice(2);
}
function feeWord(fee) {
  return fee.toString(16).padStart(64, "0");
}

// slot0() selector 0x3850c7bd. First word of the return is sqrtPriceX96.
// price_raw (token1 per token0, atomic units) = (sqrtP / 2^96)^2.
// Human price of token0 in token1 = price_raw * 10^(dec0 - dec1).
// Computed in BigInt with a 1e12 scale, then converted to Number.
function priceFromSqrtP(sqrtP, dec0, dec1) {
  const Q96 = 1n << 96n;
  const SCALE = 1000000000000n; // 1e12
  const decDiff = BigInt(dec0 - dec1);
  let num = sqrtP * sqrtP * SCALE;
  let den = Q96 * Q96;
  if (decDiff >= 0n) num *= 10n ** decDiff;
  else den *= 10n ** (-decDiff);
  return Number(num) / Number(den) / 1e12;
}

async function v3PoolSlot0(tokenA, tokenB, fee) {
  const data = "0x1698ee82" + padAddress(tokenA) + padAddress(tokenB) + feeWord(fee);
  let pool;
  try {
    pool = await rpcPost("eth_call", [{ to: V3_FACTORY, data }, "latest"]);
  } catch (e) {
    return { error: `v3_getPool_failed: ${e && e.message ? e.message : e}` };
  }
  if (!pool || pool === "0x0000000000000000000000000000000000000000000000000000000000000000") {
    return { error: "no_v3_pool" };
  }
  const poolAddress = "0x" + pool.slice(-40);
  let slot0;
  try {
    slot0 = await rpcPost("eth_call", [{ to: poolAddress, data: "0x3850c7bd" }, "latest"]);
  } catch (e) {
    return { error: `v3_slot0_failed: ${e && e.message ? e.message : e}` };
  }
  if (!slot0 || slot0.length < 66) return { error: "v3_bad_slot0" };
  return { sqrtP: BigInt("0x" + slot0.slice(2, 66)), pool: poolAddress };
}

// WETH/USD fully on-chain: V3 WETH/USDC pool slot0 (WETH is token0,
// USDC token1). Used when CoinGecko is rate-limited/unavailable.
async function v3WethUsd() {
  for (const fee of [500, 3000]) {
    const r = await v3PoolSlot0(WELL_KNOWN.WETH.address, WELL_KNOWN.USDC.address, fee);
    if (r.error) continue;
    const price = priceFromSqrtP(r.sqrtP, 18, 6);
    if (Number.isFinite(price) && price > 0) return { price_usd: price, pool: r.pool, fee };
  }
  return { error: "no_v3_weth_usdc_pool" };
}

// Uniswap V3 fallback: price of `address` in WETH from the token/WETH
// pool slot0 (fee tiers 3000, 500, 10000 — first pool that exists),
// times WETH/USD.
async function v3Price(address, decimals, wethUsd) {
  if (decimals === null) return { error: "v3_unknown_decimals" };
  for (const fee of [3000, 500, 10000]) {
    const r = await v3PoolSlot0(address, WELL_KNOWN.WETH.address, fee);
    if (r.error) continue;
    const weth = WELL_KNOWN.WETH.address;
    const tokenIs0 = address.toLowerCase() < weth.toLowerCase();
    const dec0 = tokenIs0 ? decimals : 18;
    const dec1 = tokenIs0 ? 18 : decimals;
    const priceInWeth = tokenIs0
      ? priceFromSqrtP(r.sqrtP, dec0, dec1)
      : 1 / priceFromSqrtP(r.sqrtP, dec0, dec1);
    if (!Number.isFinite(priceInWeth) || priceInWeth <= 0) continue;
    return { price_usd: priceInWeth * wethUsd, price_change_24h_pct: null, source: "uniswap-v3", pool: r.pool, fee };
  }
  return { error: "no_v3_pool_with_weth" };
}

// Test-only exports for the V3 fallback path.
export const __test = { v3WethUsd, v3Price, priceFromSqrtP };

export async function checkTokenPrices(tokensInput) {
  const started = Date.now();
  const deadline = started + TIME_BUDGET_MS;
  const notes = [];

  // Normalize: addresses as-is, symbols via the verified map, deduped.
  const requested = [];
  const seen = new Set();
  for (const raw of tokensInput || []) {
    if (typeof raw !== "string") continue;
    const s = raw.trim();
    if (!s) continue;
    let address = null;
    let label = s;
    if (isAddress(s)) {
      address = s;
      label = ADDRESS_TO_SYMBOL[s.toLowerCase()] || s;
    } else {
      const sym = s.toUpperCase();
      const known = WELL_KNOWN[sym];
      if (!known) {
        requested.push({ label: s, address: null, error: `unknown symbol "${s}" — use a 0x contract address or one of: ${Object.keys(WELL_KNOWN).join(", ")}` });
        continue;
      }
      address = known.address;
      label = sym;
    }
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    requested.push({ label, address, error: null });
  }

  const prices = [];
  const missing = [];
  let wethUsd = null;

  for (const req of requested) {
    if (Date.now() > deadline) {
      missing.push({ token: req.label, address: req.address, reason: "time budget spent before pricing" });
      continue;
    }
    if (req.error) {
      missing.push({ token: req.label, address: req.address, reason: req.error });
      continue;
    }
    // Primary: CoinGecko by contract (one call per token).
    const cg = await cgPriceByContract(req.address);
    await sleep(CG_DELAY_MS);
    if (!cg.error) {
      const meta = await tokenMeta(req.address);
      prices.push({
        address: req.address,
        symbol: meta.symbol || req.label,
        price_usd: cg.price_usd,
        price_change_24h_pct: cg.price_change_24h_pct,
        source: "coingecko",
      });
      if (req.address.toLowerCase() === WELL_KNOWN.WETH.address.toLowerCase()) wethUsd = cg.price_usd;
      continue;
    }
    if (cg.error === "coingecko_rate_limited") {
      notes.push("CoinGecko rate-limited a call (free tier ~5-15/min); affected tokens fell back to Uniswap V3 where possible.");
    }
    // Fallback: Uniswap V3 slot0 vs WETH. WETH/USD from CoinGecko if
    // available, else the on-chain V3 WETH/USDC pool — so the fallback
    // works even when CoinGecko is fully rate-limited.
    if (wethUsd === null) {
      const wethCg = await cgPriceByContract(WELL_KNOWN.WETH.address);
      await sleep(CG_DELAY_MS);
      if (!wethCg.error) {
        wethUsd = wethCg.price_usd;
      } else {
        const wethV3 = await v3WethUsd();
        if (!wethV3.error) {
          wethUsd = wethV3.price_usd;
          notes.push(`WETH/USD came from the on-chain V3 WETH/USDC pool (${wethV3.pool}, fee ${wethV3.fee}) because CoinGecko was unavailable.`);
        }
      }
    }
    if (wethUsd === null) {
      missing.push({ token: req.label, address: req.address, reason: `coingecko: ${cg.error}; WETH/USD also unavailable (CoinGecko + V3 pool both failed), so the V3 fallback could not price it` });
      continue;
    }
    const meta = await tokenMeta(req.address);
    const v3 = await v3Price(req.address, meta.decimals, wethUsd);
    if (!v3.error) {
      prices.push({
        address: req.address,
        symbol: meta.symbol || req.label,
        price_usd: v3.price_usd,
        price_change_24h_pct: null,
        source: "uniswap-v3",
      });
    } else {
      missing.push({ token: req.label, address: req.address, reason: `coingecko: ${cg.error}; uniswap-v3: ${v3.error}` });
    }
  }

  return {
    ok: true,
    service: "benjiworks-base-token-price",
    price_usd: PRICE_USD,
    input: { tokens: requested.map((r) => r.label) },
    counts: { requested: requested.length, priced: prices.length, missing: missing.length },
    prices,
    missing,
    notes: notes.concat([
      "Prices are live at call time. CoinGecko free tier allows one contract address per request and ~5-15 calls/min; a 10-token batch uses ~10 of the minute budget. 24h change comes from CoinGecko only — V3-fallback prices have no 24h change. This reports market prices; it is not investment advice and does not predict prices.",
    ]),
  };
}

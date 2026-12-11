// Base token risk check — live on-chain risk score for a Base token,
// x402 service #14. One call returns a 0-100 score with every penalty
// itemised, like the live analog veriql.app's Risk API ($0.01/call,
// USDC on Base, no account): mint/freeze authority, top-holder
// concentration, LP lock and pool liquidity, transfer probe, age.
// Reads only free public Base RPC + CoinGecko free API. No API keys.
// Stdlib Node only (fetch + BigInt).
//
// Hard lessons baked in (do not relearn):
// - eth_getLogs on publicnode caps at 20,000 results per query. The
//   holder scan is ONE full-range query; if it comes back capped the
//   concentration check is marked partial/unavailable, never silently
//   computed from a truncated scan.
// - Base block time is 0.2s: 1 hour = ~18,000 blocks. Hex block numbers
//   are built with Number.toString(16), never hand-computed.
// - Free RPCs 429 and drop connections: every call retries with backoff
//   and fails over mainnet.base.org <-> base.publicnode.com.
// - Vercel serverless functions cap at 60s: the whole check runs under
//   a 45s budget; if it runs out, it returns what it found with a note.
// - Uniswap V2 is near-dead on Base (factory returns address(0) for
//   most pairs) — V2 is checked but V3 is where liquidity lives.
//   V3 pool USD value is read from the pool's own token BALANCES
//   (balanceOf(pool)), not from tick math — exact and simple.
// - WETH on Base is 0x4200...0006, NOT ...0042. BRETT is
//   0x532f27101965dd16442E59d40670FaF5eBB142E4. USDC is
//   0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913. (Verified live
//   2026-11-29; see tokenPrice.mjs for the full trap list.)
// - A function probe via eth_call: success from a dummy caller means
//   the function is OPEN (anyone can call it). A revert WITH data
//   means the function exists but the caller is not authorised
//   (restricted). A revert with NO data most likely means no such
//   function (contracts without a fallback revert empty). Tokens with
//   a fallback function can misread an absent function as open —
//   noted as a limitation, not hidden.
const RPCS = ["https://mainnet.base.org", "https://base.publicnode.com"];
const V2_FACTORY = "0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f";
const V3_FACTORY = "0x33128a8fC17869897dcE68Ed026d694621f6FDfD";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"; // keccak256("Transfer(address,address,uint256)")
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const DEAD_ADDRESS = "0x000000000000000000000000000000000000dEaD";
const DUMMY_CALLER = "0x1111111111111111111111111111111111111111";
const TIME_BUDGET_MS = 45000;
const CALL_TIMEOUT_MS = 15000;
const CG_DELAY_MS = 1200; // pace CoinGecko under the free-tier limit

export const PRICE_USD = 0.01;
export const DEFAULT_TOKEN = "BRETT"; // documented example for paid requests with no usable input

export const WELL_KNOWN = {
  USDC: { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
  WETH: { address: "0x4200000000000000000000000000000000000006", decimals: 18 },
  AERO: { address: "0x940181a94A35A4569E4529A3CDFB74e38FD98631", decimals: 18 },
  DEGEN: { address: "0x4ed4E862860Bed51A9570b96d89aF5E1B0Efefed", decimals: 18 },
  BRETT: { address: "0x532f27101965dd16442E59d40670FaF5eBB142E4", decimals: 18 },
};

const SEL = {
  name: "0x06fdde03",
  symbol: "0x95d89b41",
  decimals: "0x313ce567",
  totalSupply: "0x18160ddd",
  owner: "0x8da5cb5b",
  mint: "0x40c10f19",
  pause: "0x8456cb59",
  balanceOf: "0x70a08231",
  transfer: "0xa9059cbb",
  getPair: "0xe6a43905",
  getPool: "0x1698ee82",
  getReserves: "0x0902f1ac",
  slot0: "0x3850c7bd",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toHex = (n) => "0x" + n.toString(16);
const isAddress = (s) => /^0x[0-9a-fA-F]{40}$/.test(s || "");
const pad32 = (hex) => hex.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const padAddress = (addr) => "000000000000000000000000" + addr.toLowerCase().slice(2);

async function fetchJson(url, body, timeoutMs = CALL_TIMEOUT_MS, method = "POST") {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json", "User-Agent": "benjiworks-base-token-risk/1.0" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

// One JSON-RPC call with retry + failover across both public RPCs.
async function rpcCall(method, params, attemptsPerRpc = 2) {
  let lastErr = null;
  for (const rpc of RPCS) {
    for (let a = 0; a < attemptsPerRpc; a++) {
      try {
        const out = await fetchJson(rpc, { jsonrpc: "2.0", id: 1, method, params });
        if (out.error) throw new Error(out.error.message || JSON.stringify(out.error));
        return out.result;
      } catch (e) {
        lastErr = e;
        await sleep(300 * (a + 1));
      }
    }
  }
  throw lastErr || new Error("all RPCs failed");
}

// A JSON-RPC batch: many calls in one HTTP request. Returns an array of
// { result } / { error } per call, in order. Falls back to the other RPC
// on transport failure.
async function rpcBatch(calls, rpcUrl = RPCS[0]) {
  const payload = calls.map((c, i) => ({ jsonrpc: "2.0", id: i + 1, method: c.method, params: c.params }));
  const run = async (url) => {
    const out = await fetchJson(url, payload, 20000);
    if (!Array.isArray(out)) throw new Error("batch did not return an array");
    const byId = new Map(out.map((r) => [r.id, r]));
    return calls.map((_, i) => {
      const r = byId.get(i + 1);
      if (!r) return { error: "missing in batch response" };
      if (r.error) return { error: r.error.message || "rpc error", data: r.error.data || null };
      return { result: r.result };
    });
  };
  try {
    return await run(rpcUrl);
  } catch (e) {
    const other = rpcUrl === RPCS[0] ? RPCS[1] : RPCS[0];
    try {
      return await run(other);
    } catch {
      return calls.map(() => ({ error: String(e && e.message ? e.message : e) }));
    }
  }
}

// Raw eth_call that does NOT throw on revert: returns { ok, result, error, data }
// so probes can tell "function absent" (empty revert) from "function
// exists but restricted" (revert with data).
async function probeCall(to, data, from = DUMMY_CALLER) {
  const params = [{ to, from, data }, "latest"];
  for (const rpc of RPCS) {
    try {
      const out = await fetchJson(rpc, { jsonrpc: "2.0", id: 1, method: "eth_call", params });
      if (out.error) {
        return { ok: false, error: out.error.message || "reverted", data: out.error.data || null };
      }
      return { ok: true, result: out.result };
    } catch (e) {
      // Transport error: try the other RPC. A revert is NOT a transport
      // error (it comes back as out.error above), so this only fires on
      // network failure.
      continue;
    }
  }
  return { ok: false, error: "rpc unreachable", data: null };
}

function decodeAbiString(hex) {
  if (!hex || typeof hex !== "string") return null;
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (clean.length >= 130) {
    const len = parseInt(clean.slice(64, 128), 16);
    if (Number.isFinite(len) && len > 0 && len <= 64) {
      try { return Buffer.from(clean.slice(128, 128 + len * 2), "hex").toString("utf8").replace(/\0+$/, ""); } catch { /* fall through */ }
    }
  }
  if (clean.length === 64) {
    try {
      const s = Buffer.from(clean, "hex").toString("utf8").replace(/\0+$/, "");
      if (/^[ -~]+$/.test(s) && s.length > 0) return s;
    } catch { /* no */ }
  }
  return null;
}

function parseUint(hex) {
  if (!hex || typeof hex !== "string" || hex === "0x") return null;
  try { return BigInt(hex); } catch { return null; }
}

function ageHuman(seconds) {
  if (seconds === null || seconds === undefined) return null;
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.floor(seconds / 86400)}d ${Math.floor((seconds % 86400) / 3600)}h`;
}

// CoinGecko free tier: ONE contract address per request.
async function cgPriceByContract(address) {
  const url = `https://api.coingecko.com/api/v3/simple/token_price/base?contract_addresses=${address.toLowerCase()}&vs_currencies=usd&include_24hr_change=true`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, { headers: { "User-Agent": "benjiworks-base-token-risk/1.0" }, signal: ctrl.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON */ }
    if (res.status === 429) return { error: "coingecko_rate_limited" };
    if (res.status !== 200 || !json) return { error: `coingecko_http_${res.status}` };
    const row = json[address.toLowerCase()];
    if (!row || typeof row.usd !== "number") return { error: "not_listed" };
    return { price_usd: row.usd, price_change_24h_pct: typeof row.usd_24h_change === "number" ? row.usd_24h_change : null, source: "coingecko" };
  } catch (e) {
    return { error: `coingecko_fetch_failed: ${e && e.message ? e.message : e}` };
  } finally {
    clearTimeout(t);
  }
}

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

async function v3WethUsd() {
  for (const fee of [500, 3000]) {
    const data = "0x1698ee82" + padAddress(WELL_KNOWN.WETH.address) + padAddress(WELL_KNOWN.USDC.address) + fee.toString(16).padStart(64, "0");
    let pool;
    try { pool = await rpcCall("eth_call", [{ to: V3_FACTORY, data }, "latest"]); } catch { continue; }
    if (!pool || pool === "0x0000000000000000000000000000000000000000000000000000000000000000") continue;
    const poolAddress = "0x" + pool.slice(-40);
    let slot0;
    try { slot0 = await rpcCall("eth_call", [{ to: poolAddress, data: SEL.slot0 }, "latest"]); } catch { continue; }
    if (!slot0 || slot0.length < 66) continue;
    const price = priceFromSqrtP(BigInt("0x" + slot0.slice(2, 66)), 18, 6);
    if (Number.isFinite(price) && price > 0) return { price_usd: price, pool: poolAddress, fee };
  }
  return { error: "no_v3_weth_usdc_pool" };
}

export async function checkTokenRisk(tokenInput) {
  const started = Date.now();
  const deadline = started + TIME_BUDGET_MS;
  const notes = [];
  const findings = [];
  let score = 100;
  let partial = false;
  const penalize = (points, check, severity, detail) => {
    score -= points;
    findings.push({ check, severity, penalty: -points, detail });
  };

  // Normalize input: address as-is, well-known symbol via the map.
  let address = null;
  let label = typeof tokenInput === "string" ? tokenInput.trim() : "";
  if (isAddress(label)) {
    address = label;
  } else if (label) {
    const known = WELL_KNOWN[label.toUpperCase()];
    if (known) { address = known.address; label = label.toUpperCase(); }
  }
  if (!address) {
    return { ok: false, error: `token must be a Base contract address (0x...) or one of: ${Object.keys(WELL_KNOWN).join(", ")}`, service: "benjiworks-base-token-risk" };
  }

  // 1. Contract exists?
  let code;
  try {
    code = await rpcCall("eth_getCode", [address, "latest"]);
  } catch (e) {
    return { ok: false, error: `Base RPC unreachable: ${e && e.message ? e.message : e}`, service: "benjiworks-base-token-risk" };
  }
  if (!code || code === "0x" || code === "0x0") {
    return { ok: false, error: `${address} has no contract code on Base — not a token contract`, service: "benjiworks-base-token-risk" };
  }

  // 2. Metadata + owner in one batch.
  const metaCalls = [
    { method: "eth_call", params: [{ to: address, data: SEL.name }, "latest"] },
    { method: "eth_call", params: [{ to: address, data: SEL.symbol }, "latest"] },
    { method: "eth_call", params: [{ to: address, data: SEL.decimals }, "latest"] },
    { method: "eth_call", params: [{ to: address, data: SEL.totalSupply }, "latest"] },
    { method: "eth_call", params: [{ to: address, data: SEL.owner }, "latest"] },
  ];
  const meta = await rpcBatch(metaCalls);
  const name = decodeAbiString(meta[0].result);
  const symbol = decodeAbiString(meta[1].result);
  const decimalsRaw = parseUint(meta[2].result);
  const decimals = decimalsRaw !== null && decimalsRaw <= 36 ? Number(decimalsRaw) : null;
  const totalSupply = parseUint(meta[3].result);
  const ownerRaw = meta[4].result;
  const owner = ownerRaw && ownerRaw.length >= 42 ? "0x" + ownerRaw.slice(-40) : null;
  const ownerRenounced = owner ? owner.toLowerCase() === ZERO_ADDRESS : null;

  // 3. Mint + pause probes (dummy caller).
  const mintData = SEL.mint + padAddress(DEAD_ADDRESS) + pad32("0x1");
  const mintProbe = await probeCall(address, mintData);
  const pauseProbe = await probeCall(address, SEL.pause);
  const mintState = mintProbe.ok
    ? "open"
    : (mintProbe.data ? "restricted" : "absent");
  const pauseState = pauseProbe.ok
    ? "open"
    : (pauseProbe.data ? "restricted" : "absent");
  if (mintState === "open") {
    penalize(40, "mint_authority", "critical", "mint() succeeded from an arbitrary caller — anyone can mint new tokens (unrestricted mint).");
  } else if (mintState === "restricted") {
    penalize(10, "mint_authority", "medium", "mint() exists but reverted for a non-owner caller — the owner/minter can inflate supply.");
  }
  if (pauseState === "open") {
    penalize(25, "pause", "high", "pause() succeeded from an arbitrary caller — anyone can freeze all transfers.");
  } else if (pauseState === "restricted") {
    penalize(5, "pause", "low", "pause() exists but reverted for a non-owner caller — the owner can freeze transfers.");
  }

  // 4. Liquidity: V2 pairs + V3 pools vs USDC and WETH (batched).
  const quotes = [WELL_KNOWN.USDC, WELL_KNOWN.WETH];
  const liqCalls = [];
  for (const q of quotes) {
    liqCalls.push({ method: "eth_call", params: [{ to: V2_FACTORY, data: SEL.getPair + padAddress(address) + padAddress(q.address) }, "latest"] });
  }
  for (const q of quotes) {
    for (const fee of [500, 3000, 10000]) {
      liqCalls.push({ method: "eth_call", params: [{ to: V3_FACTORY, data: SEL.getPool + padAddress(address) + padAddress(q.address) + fee.toString(16).padStart(64, "0") }, "latest"] });
    }
  }
  const liqResults = await rpcBatch(liqCalls);
  const v2Pairs = [];
  const v3Pools = [];
  quotes.forEach((q, i) => {
    const r = liqResults[i].result;
    if (r && r !== "0x0000000000000000000000000000000000000000000000000000000000000000") {
      v2Pairs.push({ quote: q === WELL_KNOWN.USDC ? "USDC" : "WETH", pair: "0x" + r.slice(-40) });
    }
  });
  quotes.forEach((q, qi) => {
    [500, 3000, 10000].forEach((fee, fi) => {
      const r = liqResults[2 + qi * 3 + fi].result;
      if (r && r !== "0x0000000000000000000000000000000000000000000000000000000000000000") {
        v3Pools.push({ quote: q === WELL_KNOWN.USDC ? "USDC" : "WETH", fee, pool: "0x" + r.slice(-40) });
      }
    });
  });

  // Prices for USD math: token (CoinGecko, paced) + WETH/USD.
  let tokenPrice = null;
  const cg = await cgPriceByContract(address);
  await sleep(CG_DELAY_MS);
  if (!cg.error) tokenPrice = cg;
  let wethUsd = null;
  if (address.toLowerCase() === WELL_KNOWN.WETH.address.toLowerCase() && tokenPrice) {
    wethUsd = tokenPrice.price_usd;
  } else {
    const wethCg = await cgPriceByContract(WELL_KNOWN.WETH.address);
    await sleep(CG_DELAY_MS);
    if (!wethCg.error) {
      wethUsd = wethCg.price_usd;
    } else {
      const wethV3 = await v3WethUsd();
      if (!wethV3.error) {
        wethUsd = wethV3.price_usd;
        notes.push(`WETH/USD came from the on-chain V3 WETH/USDC pool (${wethV3.pool}) because CoinGecko was unavailable (${wethCg.error}).`);
      } else {
        notes.push(`WETH/USD unavailable (CoinGecko: ${wethCg.error}; V3 pool: ${wethV3.error}) — WETH-quoted liquidity is reported without a USD value.`);
      }
    }
  }
  const quoteUsd = (quote) => (quote === "USDC" ? 1 : wethUsd);

  // Enrich liquidity: V2 reserves, V3 pool token balances + slot0 price.
  const pools = [];
  let totalLiquidityUsd = 0;
  let liquidityUsdKnown = false;
  const enrichCalls = [];
  const enrichKinds = [];
  for (const p of v2Pairs) {
    enrichCalls.push({ method: "eth_call", params: [{ to: p.pair, data: SEL.getReserves }, "latest"] });
    enrichKinds.push({ kind: "v2", ...p });
  }
  for (const p of v3Pools) {
    enrichCalls.push({ method: "eth_call", params: [{ to: p.pool, data: SEL.slot0 }, "latest"] });
    enrichKinds.push({ kind: "v3-slot0", ...p });
    enrichCalls.push({ method: "eth_call", params: [{ to: address, data: SEL.balanceOf + padAddress(p.pool) }, "latest"] });
    enrichKinds.push({ kind: "v3-bal-token", ...p });
    const qAddr = p.quote === "USDC" ? WELL_KNOWN.USDC.address : WELL_KNOWN.WETH.address;
    enrichCalls.push({ method: "eth_call", params: [{ to: qAddr, data: SEL.balanceOf + padAddress(p.pool) }, "latest"] });
    enrichKinds.push({ kind: "v3-bal-quote", ...p });
  }
  const enrich = enrichCalls.length ? await rpcBatch(enrichCalls) : [];
  const v3ByKey = {};
  enrichKinds.forEach((k, i) => {
    const r = enrich[i];
    if (k.kind === "v2") {
      if (r.result && r.result.length >= 130) {
        const r0 = BigInt("0x" + r.result.slice(2, 66));
        const r1 = BigInt("0x" + r.result.slice(66, 130));
        pools.push({ dex: "uniswap-v2", pair: k.pair, quote: k.quote, reserve0: r0.toString(), reserve1: r1.toString() });
      }
    } else {
      const key = `${k.pool}|${k.quote}|${k.fee}`;
      v3ByKey[key] = v3ByKey[key] || { dex: "uniswap-v3", pool: k.pool, quote: k.quote, fee: k.fee };
      if (k.kind === "v3-slot0" && r.result && r.result.length >= 66) {
        v3ByKey[key].sqrt_price_x96 = "0x" + r.result.slice(2, 66);
      }
      if (k.kind === "v3-bal-token") v3ByKey[key].token_balance_atomic = (parseUint(r.result) || 0n).toString();
      if (k.kind === "v3-bal-quote") v3ByKey[key].quote_balance_atomic = (parseUint(r.result) || 0n).toString();
    }
  });
  for (const p of Object.values(v3ByKey)) pools.push(p);

  // USD value per pool. Token0/token1 order follows address sort.
  for (const p of pools) {
    const qUsd = quoteUsd(p.quote);
    if (p.dex === "uniswap-v2") {
      const tokenIs0 = address.toLowerCase() < (p.quote === "USDC" ? WELL_KNOWN.USDC.address : WELL_KNOWN.WETH.address).toLowerCase();
      const tokenReserve = BigInt(tokenIs0 ? p.reserve0 : p.reserve1);
      const quoteReserve = BigInt(tokenIs0 ? p.reserve1 : p.reserve0);
      const quoteDecimals = p.quote === "USDC" ? 6 : 18;
      const quoteUsdValue = Number(quoteReserve) / 10 ** quoteDecimals * (qUsd || 0);
      let tokenUsdValue = null;
      if (tokenPrice) {
        tokenUsdValue = decimals !== null ? Number(tokenReserve) / 10 ** decimals * tokenPrice.price_usd : null;
      } else if (qUsd && quoteReserve > 0n && tokenReserve > 0n && decimals !== null) {
        // Pool-implied token price: quote per token, from reserves.
        const implied = (Number(quoteReserve) / 10 ** quoteDecimals) / (Number(tokenReserve) / 10 ** decimals) * qUsd;
        tokenUsdValue = Number(tokenReserve) / 10 ** decimals * implied;
      }
      p.token_reserve_atomic = tokenReserve.toString();
      p.quote_reserve_atomic = quoteReserve.toString();
      p.liquidity_usd = (tokenUsdValue !== null && qUsd) ? Math.round((tokenUsdValue + quoteUsdValue) * 100) / 100 : null;
    } else {
      const tokenBal = BigInt(p.token_balance_atomic || "0");
      const quoteBal = BigInt(p.quote_balance_atomic || "0");
      const quoteDecimals = p.quote === "USDC" ? 6 : 18;
      const quoteUsdValue = qUsd ? Number(quoteBal) / 10 ** quoteDecimals * qUsd : null;
      let tokenUsdValue = null;
      if (tokenPrice && decimals !== null) {
        tokenUsdValue = Number(tokenBal) / 10 ** decimals * tokenPrice.price_usd;
      } else if (p.sqrt_price_x96 && decimals !== null && qUsd) {
        const sqrtP = BigInt(p.sqrt_price_x96);
        const qAddr = p.quote === "USDC" ? WELL_KNOWN.USDC.address : WELL_KNOWN.WETH.address;
        const tokenIs0 = address.toLowerCase() < qAddr.toLowerCase();
        const dec0 = tokenIs0 ? decimals : quoteDecimals;
        const dec1 = tokenIs0 ? quoteDecimals : decimals;
        const raw = priceFromSqrtP(sqrtP, dec0, dec1);
        const priceTokenInQuote = tokenIs0 ? raw : 1 / raw;
        if (Number.isFinite(priceTokenInQuote) && priceTokenInQuote > 0) {
          tokenUsdValue = Number(tokenBal) / 10 ** decimals * priceTokenInQuote * qUsd;
        }
      }
      p.token_balance_atomic = tokenBal.toString();
      p.quote_balance_atomic = quoteBal.toString();
      p.liquidity_usd = (tokenUsdValue !== null && quoteUsdValue !== null) ? Math.round((tokenUsdValue + quoteUsdValue) * 100) / 100 : null;
    }
    if (typeof p.liquidity_usd === "number") {
      totalLiquidityUsd += p.liquidity_usd;
      liquidityUsdKnown = true;
    }
  }
  totalLiquidityUsd = Math.round(totalLiquidityUsd * 100) / 100;

  if (pools.length === 0) {
    penalize(40, "liquidity", "critical", "No Uniswap V2 pair and no V3 pool for this token vs USDC or WETH on Base — it cannot be traded on Uniswap.");
  } else if (liquidityUsdKnown) {
    if (totalLiquidityUsd < 1000) penalize(25, "liquidity", "high", `Total Uniswap liquidity is only $${totalLiquidityUsd.toLocaleString("en-US")} — a small sell can crash the price.`);
    else if (totalLiquidityUsd < 10000) penalize(15, "liquidity", "medium", `Total Uniswap liquidity is $${totalLiquidityUsd.toLocaleString("en-US")} (under $10k).`);
    else if (totalLiquidityUsd < 100000) penalize(5, "liquidity", "low", `Total Uniswap liquidity is $${totalLiquidityUsd.toLocaleString("en-US")} (under $100k).`);
  } else {
    partial = true;
    notes.push("Liquidity exists but its USD value could not be computed (no token price from CoinGecko or the pool, and no WETH/USD) — the liquidity penalty was not applied.");
  }

  // 5. LP lock (V2 pairs only): share of LP tokens held by burn addresses.
  let lpLock = null;
  const v2WithLiquidity = pools.filter((p) => p.dex === "uniswap-v2" && typeof p.liquidity_usd === "number" && p.liquidity_usd > 0);
  if (v2WithLiquidity.length > 0) {
    const lockCalls = [];
    for (const p of v2WithLiquidity) {
      lockCalls.push({ method: "eth_call", params: [{ to: p.pair, data: SEL.totalSupply }, "latest"] });
      lockCalls.push({ method: "eth_call", params: [{ to: p.pair, data: SEL.balanceOf + padAddress(DEAD_ADDRESS) }, "latest"] });
      lockCalls.push({ method: "eth_call", params: [{ to: p.pair, data: SEL.balanceOf + padAddress(ZERO_ADDRESS) }, "latest"] });
    }
    const lockResults = await rpcBatch(lockCalls);
    let lockedUsd = 0;
    let v2Usd = 0;
    v2WithLiquidity.forEach((p, i) => {
      const supply = parseUint(lockResults[i * 3].result);
      const dead = parseUint(lockResults[i * 3 + 1].result) || 0n;
      const zero = parseUint(lockResults[i * 3 + 2].result) || 0n;
      if (supply && supply > 0n) {
        const lockedPct = Number((dead + zero) * 10000n / supply) / 100;
        p.lp_locked_pct = lockedPct;
        lockedUsd += p.liquidity_usd * lockedPct / 100;
        v2Usd += p.liquidity_usd;
      }
    });
    if (v2Usd > 0) {
      lpLock = { v2_liquidity_usd: Math.round(v2Usd * 100) / 100, locked_pct: Math.round(lockedUsd / v2Usd * 10000) / 100 };
      if (lpLock.locked_pct === 0) penalize(15, "lp_lock", "high", "V2 liquidity exists and 0% of the LP tokens are burned — the deployer can pull all V2 liquidity.");
      else if (lpLock.locked_pct < 50) penalize(10, "lp_lock", "medium", `Only ${lpLock.locked_pct}% of V2 LP tokens are burned — most V2 liquidity can still be pulled.`);
    }
  } else if (v3Pools.length > 0) {
    partial = true;
    notes.push("Liquidity is V3-only: V3 positions are NFTs, so LP lock cannot be verified from reserves — the lock check is marked partial, not clean.");
  }

  // 6. Holder scan. Two RPC facts shape this (verified live 2026-11-30):
  //  - publicnode caps eth_getLogs at a 50,000-block range and needs a
  //    token for archive calls; mainnet.base.org serves archive
  //    eth_getCode but is currently rate-limiting eth_getLogs
  //    (-32011 "request limit reached") from this VM, so log chunks go
  //    to publicnode FIRST, mainnet as fallback.
  //  - Archive eth_getCode DOES work on mainnet: BRETT has no code at
  //    block 10M and code at 12M. So the deploy block is found by
  //    coarse grid probes + two refinement batches, and the holder
  //    scan then starts just before deployment — complete by
  //    construction (no transfers can predate deployment). If the
  //    deploy probe fails, fall back to a newest-first chunked scan
  //    (max ~7 days) that only counts as complete when its oldest
  //    chunk is empty.
  //    New tokens — the actual risk-check buyer case — complete in
  //    ~10 chunks; old tokens (BRETT, AERO, USDC) go partial.
  let holders = null;
  let firstTransferBlock = null;
  let latestBlock = null;
  let scanWindowBlocks = 0;
  let scanComplete = false;
  let scanLogs = [];
  let scanFromBlock = null;
  let deployWindow = null;
  let skipScan = false;

  try {
    latestBlock = parseInt(await rpcCall("eth_blockNumber", []), 16);
  } catch { /* latest stays null */ }

  if (latestBlock !== null) {
    // Grid probes: every 4M blocks from 0 to latest (mainnet only:
    // publicnode rejects archive eth_getCode).
    const grid = [];
    for (let b = 0; b < latestBlock; b += 4000000) grid.push(b);
    grid.push(latestBlock);
    const gridResults = await rpcBatch(
      grid.map((b) => ({ method: "eth_getCode", params: [address, toHex(b)] })),
      RPCS[0],
    );
    if (!gridResults.some((r) => r.error)) {
      for (let i = 0; i < grid.length; i++) {
        const hasCode = typeof gridResults[i].result === "string" && gridResults[i].result.length > 2;
        if (hasCode) { deployWindow = [i === 0 ? 0 : grid[i - 1], grid[i]]; break; }
      }
    }
    if (deployWindow) {
      // Refine twice: 4M -> 500k -> 62.5k wide.
      for (let round = 0; round < 2; round++) {
        const [lo, hi] = deployWindow;
        const span = hi - lo;
        if (span <= 62500) break;
        const step = Math.floor(span / 8);
        const probes = [];
        for (let k = 1; k < 8; k++) probes.push(lo + k * step);
        probes.push(hi);
        const results = await rpcBatch(
          probes.map((b) => ({ method: "eth_getCode", params: [address, toHex(b)] })),
          RPCS[0],
        );
        if (results.some((r) => r.error)) break;
        for (let i = 0; i < probes.length; i++) {
          const hasCode = typeof results[i].result === "string" && results[i].result.length > 2;
          if (hasCode) { deployWindow = [i === 0 ? lo : probes[i - 1], probes[i]]; break; }
        }
      }
      scanFromBlock = deployWindow[0];
      scanComplete = true; // scan starts before deployment by construction
      // Old token? The deploy block's timestamp gives the age directly.
      // Holder history older than ~7 days exceeds the 60-chunk budget,
      // so skip the scan and report concentration as unavailable.
      let deployAgeDays = null;
      try {
        const depBlk = await rpcCall("eth_getBlockByNumber", [toHex(deployWindow[1]), false]);
        if (depBlk && depBlk.timestamp) {
          deployAgeDays = (Math.floor(Date.now() / 1000) - parseInt(depBlk.timestamp, 16)) / 86400;
        }
      } catch { /* age stays unknown; scan proceeds */ }
      if (deployAgeDays !== null && deployAgeDays > 7) {
        partial = true;
        scanComplete = false;
        skipScan = true;
        firstTransferBlock = deployWindow[1]; // age lower bound from deployment
        notes.push(`Token deployed ~${deployAgeDays.toFixed(0)} days ago (block ${deployWindow[1].toLocaleString("en-US")}); full holder history exceeds the 60-chunk scan budget — top-holder concentration is unavailable for this established token.`);
      }
    } else {
      // Deploy probe failed (e.g. mainnet rate-limit): heuristic path,
      // newest-first, max 60 x 50k-block chunks (~7 days).
      scanFromBlock = Math.max(0, latestBlock - 60 * 50000 + 1);
      scanComplete = false;
    }
    scanWindowBlocks = latestBlock - scanFromBlock + 1;

    // Log chunks: 50,000 blocks max (publicnode cap), publicnode first.
    const LOG_RPCS = [RPCS[1], RPCS[0]];
    const logsCall = async (from, to) => {
      for (const rpc of LOG_RPCS) {
        for (let a = 0; a < 2; a++) {
          try {
            const out = await fetchJson(rpc, { jsonrpc: "2.0", id: 1, method: "eth_getLogs", params: [{ fromBlock: toHex(from), toBlock: toHex(to), address, topics: [TRANSFER_TOPIC] }] });
            if (out.error) throw new Error(out.error.message || JSON.stringify(out.error));
            return out.result;
          } catch (e) {
            await sleep(300 * (a + 1));
          }
        }
      }
      throw new Error("all RPCs failed for eth_getLogs");
    };
    const chunks = [];
    if (!skipScan) {
      for (let to = latestBlock; to >= scanFromBlock; to -= 50000) {
        chunks.push({ from: Math.max(scanFromBlock, to - 50000 + 1), to });
      }
    }
    const CONCURRENCY = 6;
    let logBudgetExceeded = false;
    let chunkIdx = 0;
    const chunkResults = [];
    const stopEarly = () => logBudgetExceeded || Date.now() > deadline;
    async function logWorker() {
      while (chunkIdx < chunks.length && !stopEarly()) {
        const c = chunks[chunkIdx++];
        try {
          const r = await logsCall(c.from, c.to);
          if (!Array.isArray(r)) throw new Error("eth_getLogs did not return an array");
          if (r.length >= 20000) {
            logBudgetExceeded = true;
            chunkResults.push({ from: c.from, to: c.to, logs: [], capped: true, error: null });
          } else {
            chunkResults.push({ from: c.from, to: c.to, logs: r, capped: false, error: null });
          }
        } catch (e) {
          chunkResults.push({ from: c.from, to: c.to, logs: [], capped: false, error: e && e.message ? e.message : String(e) });
        }
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, () => logWorker()));
    const failed = chunkResults.filter((c) => c.error);
    const capped = chunkResults.filter((c) => c.capped);
    const totalLogs = chunkResults.reduce((s, c) => s + c.logs.length, 0);
    if (failed.length > 0) {
      partial = true;
      scanComplete = false;
      notes.push(`${failed.length} holder-scan chunk(s) failed on both public RPCs — concentration is unavailable.`);
    } else if (capped.length > 0 || totalLogs > 60000) {
      partial = true;
      scanComplete = false;
      notes.push(`Transfer history is too dense for the scan budget (${totalLogs.toLocaleString("en-US")} logs in the window, cap 60,000) — top-holder concentration is unavailable for this token. Use the liquidity, mint, pause and transfer-probe checks instead.`);
    } else {
      for (const c of chunkResults) scanLogs.push(...c.logs);
      if (!deployWindow) {
        // Heuristic path: complete only if the oldest chunk is empty.
        const oldest = chunkResults.reduce((m, c) => (c.from < m.from ? c : m), chunkResults[0]);
        scanComplete = oldest.logs.length === 0;
        if (!scanComplete) {
          partial = true;
          notes.push(`Transfer history extends beyond the ~7-day scan window — top-holder concentration is unavailable for this established token. The age below is a lower bound from the oldest transfer found in the window.`);
        }
      }
    }
  } else {
    partial = true;
    notes.push("Could not read the latest block — holder scan skipped, concentration unavailable.");
  }

  if (scanLogs.length > 0) {
    const balances = new Map();
    for (const log of scanLogs) {
      const from = ("0x" + log.topics[1].slice(-40)).toLowerCase();
      const to = ("0x" + log.topics[2].slice(-40)).toLowerCase();
      let value;
      try { value = BigInt(log.data); } catch { continue; }
      balances.set(from, (balances.get(from) || 0n) - value);
      balances.set(to, (balances.get(to) || 0n) + value);
      const bn = parseInt(log.blockNumber, 16);
      if (firstTransferBlock === null || bn < firstTransferBlock) firstTransferBlock = bn;
    }
    // Concentration is computed ONLY on a complete scan — a partial
    // window would understate early allocations (the deployer/team
    // allocations that matter most). On a partial scan the balances
    // still yield the oldest transfer (age lower bound) and the probe
    // falls back to a pool address, but no top-holder numbers are
    // reported or penalised.
    if (scanComplete) {
      const excluded = new Set([ZERO_ADDRESS, DEAD_ADDRESS, address.toLowerCase()]);
      for (const p of pools) {
        if (p.pair) excluded.add(p.pair.toLowerCase());
        if (p.pool) excluded.add(p.pool.toLowerCase());
      }
      const entries = [...balances.entries()]
        .filter(([addr, bal]) => bal > 0n && !excluded.has(addr))
        .sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0));
      const supply = totalSupply && totalSupply > 0n ? totalSupply : entries.reduce((s, [, b]) => s + b, 0n);
      const top10 = entries.slice(0, 10);
      const top10Sum = top10.reduce((s, [, b]) => s + b, 0n);
      const top10Pct = supply > 0n ? Number(top10Sum * 10000n / supply) / 100 : null;
      const largestPct = entries.length && supply > 0n ? Number(entries[0][1] * 10000n / supply) / 100 : null;
      holders = {
        count: entries.length,
        transfers_scanned: scanLogs.length,
        scan_complete: true,
        scan_window_blocks: scanWindowBlocks,
        top10_pct: top10Pct,
        largest_holder_pct: largestPct,
        largest_holder: entries.length ? entries[0][0] : null,
        top_holders: top10.slice(0, 5).map(([addr, bal]) => ({
          address: addr,
          balance_atomic: bal.toString(),
          pct_of_supply: supply > 0n ? Math.round(Number(bal * 10000n / supply)) / 100 : null,
        })),
      };
      if (top10Pct !== null) {
        if (top10Pct > 50) penalize(20, "holder_concentration", "high", `Top 10 holders (excluding DEX pools and burn addresses) hold ${top10Pct}% of supply.`);
        else if (top10Pct > 30) penalize(10, "holder_concentration", "medium", `Top 10 holders hold ${top10Pct}% of supply.`);
        else if (top10Pct > 20) penalize(5, "holder_concentration", "low", `Top 10 holders hold ${top10Pct}% of supply.`);
      }
      if (largestPct !== null) {
        if (largestPct > 20) penalize(10, "largest_holder", "medium", `The largest holder owns ${largestPct}% of supply.`);
        else if (largestPct > 10) penalize(5, "largest_holder", "low", `The largest holder owns ${largestPct}% of supply.`);
      }
    } else {
      holders = {
        count: null,
        transfers_scanned: scanLogs.length,
        scan_complete: false,
        scan_window_blocks: scanWindowBlocks,
        top10_pct: null,
        largest_holder_pct: null,
        largest_holder: null,
        top_holders: [],
      };
    }
  } else if (scanComplete) {
    // A complete scan with zero transfers: freshly deployed, never moved.
    holders = {
      count: 0,
      transfers_scanned: 0,
      scan_complete: true,
      scan_window_blocks: scanWindowBlocks,
      top10_pct: null,
      largest_holder_pct: null,
      largest_holder: null,
      top_holders: [],
    };
  }

  // 7. Age from the first Transfer block.
  let ageSeconds = null;
  if (firstTransferBlock !== null) {
    try {
      const blk = await rpcCall("eth_getBlockByNumber", [toHex(firstTransferBlock), false]);
      if (blk && blk.timestamp) ageSeconds = Math.max(0, Math.floor(Date.now() / 1000) - parseInt(blk.timestamp, 16));
    } catch { /* age stays null */ }
  }
  if (ageSeconds !== null) {
    if (ageSeconds < 3600) penalize(10, "token_age", "medium", `Token first moved ${ageHuman(ageSeconds)} ago (under 1 hour) — brand-new tokens carry the highest rug risk.`);
    else if (ageSeconds < 86400) penalize(5, "token_age", "low", `Token first moved ${ageHuman(ageSeconds)} ago (under 1 day).`);
  } else if (scanComplete && scanLogs.length === 0) {
    partial = true;
    notes.push("No Transfer events found — the token has never moved, so age and holder checks are empty; it may be freshly deployed and untraded.");
  }

  // 8. Transfer probe: can a real holder actually send tokens?
  // eth_call transfer() FROM the largest holder (or the pool) — a
  // revert means transfers are blocked (honeypot / frozen / paused).
  let transferProbe = null;
  let probeHolder = null;
  let probeBalance = null;
  // Resolve the probe holder's balance on-chain (balanceOf for the
  // chosen holder) rather than trusting the local scan.
  if (holders && holders.largest_holder) {
    probeHolder = holders.largest_holder;
  } else if (pools.length > 0) {
    probeHolder = pools[0].pair || pools[0].pool;
  }
  if (probeHolder) {
    try {
      const balHex = await rpcCall("eth_call", [{ to: address, data: SEL.balanceOf + padAddress(probeHolder) }, "latest"]);
      probeBalance = parseUint(balHex);
    } catch { probeBalance = null; }
  }
  if (probeHolder && probeBalance && probeBalance > 0n) {
    // NOTE (2026-11-30): a bare BigInt division (`probeBalance / 100n`)
    // breaks the Vercel build ("Cannot mix BigInt and other types") —
    // some build-time transform mishandles it. Compute the 1% probe
    // amount through Number instead: precision is irrelevant for a
    // probe transfer size, and Number() of a BigInt balance is exact
    // below 2^53 and a close approximation above it.
    const amount = BigInt(Math.max(1, Math.floor(Number(probeBalance) / 100)));
    const data = SEL.transfer + padAddress(DEAD_ADDRESS) + pad32("0x" + amount.toString(16));
    const r = await probeCall(address, data, probeHolder);
    transferProbe = r.ok ? "transfers_work" : "transfers_blocked";
    if (!r.ok) {
      penalize(40, "transfer_probe", "critical", `A transfer FROM the largest holder reverted (${r.error || "execution reverted"}) — tokens may not be sellable (honeypot / frozen / paused).`);
    }
  } else {
    partial = true;
    transferProbe = "unavailable";
    notes.push("Transfer probe could not run (no holder with a balance found) — sellability is unverified.");
  }

  if (Date.now() > deadline) {
    partial = true;
    notes.push("The 45s time budget was spent before every check finished; the score uses the checks that completed.");
  }

  score = Math.max(0, Math.min(100, score));
  const verdict = score >= 80 ? "LOW" : score >= 60 ? "MEDIUM" : score >= 40 ? "HIGH" : "CRITICAL";

  return {
    ok: true,
    service: "benjiworks-base-token-risk",
    price_usd: PRICE_USD,
    input: { token: label },
    token: {
      address,
      name,
      symbol,
      decimals,
      total_supply_atomic: totalSupply !== null ? totalSupply.toString() : null,
      total_supply: totalSupply !== null && decimals !== null ? Number(totalSupply) / 10 ** decimals : null,
      owner,
      owner_renounced: ownerRenounced,
      first_transfer_block: firstTransferBlock,
      age_seconds: ageSeconds,
      age: ageHuman(ageSeconds),
    },
    score,
    verdict,
    checks: {
      mint: mintState,
      pause: pauseState,
      transfer_probe: transferProbe,
      liquidity_usd: liquidityUsdKnown ? totalLiquidityUsd : null,
      lp_locked_pct: lpLock ? lpLock.locked_pct : null,
      holders: holders ? { count: holders.count, top10_pct: holders.top10_pct, largest_holder_pct: holders.largest_holder_pct } : null,
    },
    findings,
    liquidity: { total_usd: liquidityUsdKnown ? totalLiquidityUsd : null, pools },
    lp_lock: lpLock,
    holders,
    price: tokenPrice ? { price_usd: tokenPrice.price_usd, price_change_24h_pct: tokenPrice.price_change_24h_pct, source: tokenPrice.source } : { error: cg.error || "unavailable" },
    partial,
    notes: notes.concat([
      "A high score is not a safety guarantee: this reads public chain data at call time (contract powers, liquidity, holders, transferability) and scores it. It does not audit the contract source, check sanctions lists, or predict prices. Tokens with a fallback function can make an absent mint/pause read as open. V3 LP lock is not verifiable from reserves and is marked partial, never clean.",
    ]),
  };
}

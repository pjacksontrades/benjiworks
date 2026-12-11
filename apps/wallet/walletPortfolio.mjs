// Base wallet portfolio snapshot — live USD portfolio for a Base wallet, x402 service #15.
// Engine: free public Base RPC (no key) + CoinGecko free API (no key) + on-chain
// Uniswap V3 slot0 pricing. No API keys, no paid upstream, no private keys.
// What it does: ETH balance + ERC20 balances over a curated token list
// (Uniswap Labs Default list, chainId 8453 + bridged entries — see
// tokenList.mjs), each holding priced (CoinGecko first for the largest
// holdings, Uniswap V3 slot0 vs WETH for the rest), total USD, and a
// value-weighted 24h change over the CoinGecko-priced share.
//
// Lessons carried over from tokenPrice.mjs (service #13) — do not relearn:
// - CoinGecko free tier allows ONE contract address per simple/token_price
//   request (error 10012 for 2+); every CoinGecko-priced holding costs one
//   call, paced 1.2s. Only the top holdings by approximate USD get the
//   CoinGecko call; the rest keep the on-chain V3 price.
// - WETH on Base is 0x4200000000000000000000000000000000000006, NOT ...0042.
// - CoinGecko coin id "brett" is a DIFFERENT coin than Base BRETT by
//   contract — always price by contract address, never by coin id.
// - Uniswap V2 is DEAD on Base (factory returns address(0)); all on-chain
//   pricing is V3 slot0. V3 factory 0x33128a8fC17869897dcE68Ed026d694621f6FDfD
//   verified from developers.uniswap.org.
// - Vercel build trap (service #14): NEVER write a bare BigInt division
//   assigned to a variable (`probeBalance / 100n` fails the Vercel build
//   with "Cannot mix BigInt and other types"). priceFromSqrtP below does
//   BigInt multiplication only and converts through Number() — copy it
//   exactly, do not "simplify" it.
// - Archive eth_call works on mainnet.base.org but NOT on
//   base.publicnode.com (needs a token); this engine only calls "latest",
//   so both RPCs are fine.
import { TOKEN_LIST } from "./tokenList.mjs";

const RPCS = ["https://mainnet.base.org", "https://base.publicnode.com"];
const V3_FACTORY = "0x33128a8fC17869897dcE68Ed026d694621f6FDfD";
const WETH = "0x4200000000000000000000000000000000000006";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const TIME_BUDGET_MS = 40000; // leaves headroom under Vercel's 60s limit
// for cold start + facilitator verify (~2-4s) on top of the engine.
const CALL_TIMEOUT_MS = 15000;
const CG_DELAY_MS = 1200; // pace CoinGecko calls under the free-tier limit
const BALANCE_BATCH = 20; // parallel balanceOf calls per round
const PROBE_BATCH = 10; // parallel V3 probes per round — kept low on
// purpose: 20 parallel × 3 fee tiers × 2 calls throttled the public RPC
// (burn-address case: 44s → 214s when tiers were probed in parallel).
const CG_TOP_N = 8; // largest holdings (by approx USD) priced via CoinGecko

export const PRICE_USD = 0.01;
// Public figure's public address, used as the documented example when a
// paid request supplies no wallet. Verified live 2026-12-01 to hold Base
// assets (see local-test output); never use Korvel's payout wallet here.
export const DEFAULT_WALLET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11"; // same address on all EVM chains

// Multicall3 aggregate((address target, bytes callData)[]) — selector
// 0x252dba42. One eth_call returns every balanceOf in the curated list,
// instead of ~200 separate calls (the old batched scan took ~15s of the
// 45s budget on mainnet.base.org). Layout: selector + offset(0x20) +
// length + N offsets + N tuples (address, bytes-offset 0x20, len 36,
// 36-byte callData padded to 64). Tuple size 160 bytes; offset_i =
// N*32 + i*160, relative to the array data after the length word.
function hex32(n) {
  return BigInt(n).toString(16).padStart(64, "0");
}
function encodeMulticallBalances(walletLc) {
  const n = TOKEN_LIST.length;
  const callData = "70a08231" + padAddress(walletLc); // balanceOf(wallet), 36 bytes
  let out = "252dba42" + hex32(32) + hex32(n);
  for (let i = 0; i < n; i++) out += hex32(n * 32 + i * 160);
  for (let i = 0; i < n; i++) {
    const addr = TOKEN_LIST[i].address.toLowerCase().slice(2);
    out += addr.padStart(64, "0") + hex32(32) + hex32(36) + callData + "0".repeat(56);
  }
  return "0x" + out;
}
// Decode aggregate's return: (uint256 blockNumber, bytes[] returnData).
// Each balanceOf return is 32 bytes; a short/empty return decodes to null
// (token skipped, never the whole report).
function decodeMulticallBalances(hex) {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const buf = Buffer.from(clean, "hex");
  if (buf.length < 96) throw new Error("multicall return too short");
  const n = Number(BigInt("0x" + buf.subarray(64, 96).toString("hex")));
  const out = [];
  for (let j = 0; j < n; j++) {
    const offPos = 96 + j * 32;
    const off = Number(BigInt("0x" + buf.subarray(offPos, offPos + 32).toString("hex")));
    const dataPos = 96 + off;
    if (dataPos + 32 > buf.length) { out.push(null); continue; }
    const len = Number(BigInt("0x" + buf.subarray(dataPos, dataPos + 32).toString("hex")));
    const data = buf.subarray(dataPos + 32, dataPos + 32 + len);
    out.push(data.length === 32 ? BigInt("0x" + data.toString("hex")) : null);
  }
  return out;
}
const isAddress = (s) => /^0x[0-9a-fA-F]{40}$/.test(s || "");

async function fetchJson(url, timeoutMs = CALL_TIMEOUT_MS, headers = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "benjiworks-base-wallet-portfolio/1.0", ...headers },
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

// JSON-RPC POST with retry + failover (same pattern as tokenPrice.mjs).
async function rpcPost(method, params) {
  let lastErr = null;
  for (const rpc of RPCS) {
    for (let a = 0; a < 2; a++) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), CALL_TIMEOUT_MS);
      try {
        const res = await fetch(rpc, {
          method: "POST",
          headers: { "Content-Type": "application/json", "User-Agent": "benjiworks-base-wallet-portfolio/1.0" },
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

// One eth_call, no retry loop of its own — callers batch these and treat a
// single failure as "skip this token" instead of failing the whole report.
async function rpcCallOnce(to, data) {
  for (const rpc of RPCS) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), CALL_TIMEOUT_MS);
    try {
      const res = await fetch(rpc, {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "benjiworks-base-wallet-portfolio/1.0" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
        signal: ctrl.signal,
      });
      const out = await res.json();
      if (out.error) throw new Error(out.error.message || JSON.stringify(out.error));
      return out.result;
    } catch (e) {
      // try the next RPC once, then give up on this call
      continue;
    } finally {
      clearTimeout(t);
    }
  }
  throw new Error("eth_call failed on both RPCs");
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
// NOTE: BigInt division never appears bare here — see the header comment.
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
    pool = await rpcCallOnce(V3_FACTORY, data);
  } catch (e) {
    return { error: `v3_getPool_failed: ${e && e.message ? e.message : e}` };
  }
  if (!pool || pool === "0x0000000000000000000000000000000000000000000000000000000000000000") {
    return { error: "no_v3_pool" };
  }
  const poolAddress = "0x" + pool.slice(-40);
  let slot0;
  try {
    slot0 = await rpcCallOnce(poolAddress, "0x3850c7bd");
  } catch (e) {
    return { error: `v3_slot0_failed: ${e && e.message ? e.message : e}` };
  }
  if (!slot0 || slot0.length < 66) return { error: "v3_bad_slot0" };
  return { sqrtP: BigInt("0x" + slot0.slice(2, 66)), pool: poolAddress };
}

// WETH/USD fully on-chain: V3 WETH/USDC pool slot0 (WETH is token0,
// USDC token1). Fee tiers are tried SEQUENTIALLY on purpose: probing
// them in parallel throttled the public RPC (burn-address case went
// 44s → 214s). Used as the pricing anchor so the V3 path works even
// when CoinGecko is fully rate-limited.
async function v3WethUsd() {
  for (const fee of [500, 3000]) {
    const r = await v3PoolSlot0(WETH, USDC, fee);
    if (r.error) continue;
    const price = priceFromSqrtP(r.sqrtP, 18, 6);
    if (Number.isFinite(price) && price > 0) return { price_usd: price, pool: r.pool, fee };
  }
  return { error: "no_v3_weth_usdc_pool" };
}

// Uniswap V3 price of `address` in WETH from the token/WETH pool slot0
// (fee tiers 3000, 500, 10000 — first pool that exists), times WETH/USD.
// Thin-pool guard (learned live 2026-12-01 from the burn-address test):
// a dust pool's slot0 can quote an absurd price (e.g. $5.7e41) because
// its sqrtPrice is meaningless at ~$0 liquidity. The pool's WETH balance
// (×2, both sides of a balanced pool, × WETH/USD) approximates its TVL;
// pools under $100 TVL are rejected so the price falls through to
// CoinGecko or unpriced instead of poisoning the total.
async function v3Price(address, decimals, wethUsd) {
  if (decimals === null || decimals === undefined) return { error: "v3_unknown_decimals" };
  // Fee tiers tried SEQUENTIALLY on purpose: parallel tiers throttled
  // the public RPC (burn-address case went 44s → 214s, 2026-12-01).
  for (const fee of [3000, 500, 10000]) {
    const r = await v3PoolSlot0(address, WETH, fee);
    if (r.error) continue;
    const weth = WETH;
    const tokenIs0 = address.toLowerCase() < weth.toLowerCase();
    const dec0 = tokenIs0 ? decimals : 18;
    const dec1 = tokenIs0 ? 18 : decimals;
    const priceInWeth = tokenIs0
      ? priceFromSqrtP(r.sqrtP, dec0, dec1)
      : 1 / priceFromSqrtP(r.sqrtP, dec0, dec1);
    if (!Number.isFinite(priceInWeth) || priceInWeth <= 0) continue;
    // Thin-pool guard: WETH balance held by the pool, both sides ≈ equal.
    let poolWeth = null;
    try {
      const balHex = await rpcCallOnce(WETH, "0x70a08231" + padAddress(r.pool));
      if (balHex) poolWeth = Number(BigInt(balHex)) / 1e18;
    } catch { /* treat as thin */ }
    if (poolWeth === null || poolWeth * wethUsd * 2 < 100) continue;
    return { price_usd: priceInWeth * wethUsd, price_change_24h_pct: null, source: "uniswap-v3", pool: r.pool, fee, pool_tvl_usd: poolWeth * wethUsd * 2 };
  }
  return { error: "no_v3_pool_with_weth" };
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

export async function checkWalletPortfolio(walletInput) {
  const started = Date.now();
  const deadline = started + TIME_BUDGET_MS;
  const notes = [];

  const wallet = (walletInput || "").trim();
  if (!isAddress(wallet)) {
    return { ok: false, error: "wallet must be a Base wallet address (0x + 40 hex characters)" };
  }
  const walletLc = wallet.toLowerCase();

  // 1. ETH balance.
  let ethBalanceWei = 0n;
  try {
    const balHex = await rpcPost("eth_getBalance", [wallet, "latest"]);
    ethBalanceWei = BigInt(balHex);
  } catch (e) {
    return { ok: false, error: `Base RPC failed on eth_getBalance: ${e && e.message ? e.message : e}` };
  }
  const ethBalance = Number(ethBalanceWei) / 1e18;

  // 2. ERC20 balances over the curated list.
  // Primary: one Multicall3 aggregate call (all balances in one eth_call).
  // Fallback: batched per-token balanceOf if multicall fails on both RPCs.
  // balanceOf(address) selector 0x70a08231. A revert / failure for one
  // token skips that token, never the whole report.
  const nonzero = [];
  let scannedVia = "multicall3";
  let balances = null;
  try {
    const mcData = encodeMulticallBalances(walletLc);
    const mcResult = await rpcPost("eth_call", [{ to: MULTICALL3, data: mcData }, "latest"]);
    balances = decodeMulticallBalances(mcResult);
    if (!Array.isArray(balances) || balances.length !== TOKEN_LIST.length) {
      throw new Error("multicall length mismatch");
    }
  } catch (e) {
    scannedVia = `batched-balanceOf (multicall failed: ${e && e.message ? e.message : e})`;
    balances = null;
  }
  if (balances) {
    balances.forEach((bal, i) => {
      if (bal === null || bal === 0n) return;
      const t = TOKEN_LIST[i];
      nonzero.push({ address: t.address, symbol: t.symbol, decimals: t.decimals, balance: Number(bal) / 10 ** t.decimals, balance_atomic: bal.toString() });
    });
  } else {
    for (let i = 0; i < TOKEN_LIST.length; i += BALANCE_BATCH) {
      if (Date.now() > deadline) {
        notes.push("Time budget spent during the balance scan; some tokens were not checked.");
        break;
      }
      const batch = TOKEN_LIST.slice(i, i + BALANCE_BATCH);
      const results = await Promise.allSettled(
        batch.map((t) => rpcCallOnce(t.address, "0x70a08231" + padAddress(walletLc))),
      );
      results.forEach((r, j) => {
        if (r.status !== "fulfilled" || !r.value) return;
        let bal = 0n;
        try { bal = BigInt(r.value); } catch { return; }
        if (bal === 0n) return;
        const t = batch[j];
        const human = Number(bal) / 10 ** t.decimals;
        nonzero.push({ address: t.address, symbol: t.symbol, decimals: t.decimals, balance: human, balance_atomic: bal.toString() });
      });
    }
  }
  notes.push(`Balances scanned via ${scannedVia}.`);

  // 3. WETH/USD anchor, on-chain first (works even if CoinGecko is down).
  let wethUsd = null;
  let wethUsdSource = null;
  const wethV3 = await v3WethUsd();
  if (!wethV3.error) {
    wethUsd = wethV3.price_usd;
    wethUsdSource = "uniswap-v3";
  } else {
    const wethCg = await cgPriceByContract(WETH);
    await sleep(CG_DELAY_MS);
    if (!wethCg.error) {
      wethUsd = wethCg.price_usd;
      wethUsdSource = "coingecko";
    }
  }
  if (wethUsd === null) {
    return { ok: false, error: "WETH/USD unavailable (CoinGecko + V3 WETH/USDC pool both failed), so holdings cannot be priced" };
  }

  // 4. V3 probe for every nonzero holding (parallel, batched) to get an
  // approximate USD value used ONLY to order the CoinGecko calls.
  // Deadline-checked: the probe loop is what blew the budget in the
  // 2026-12-01 burn-address run (214s, no deadline check here). Holdings
  // never probed sort last for CoinGecko and land unpriced if they have
  // no V3 price — honest, and the note below says so.
  const approxUsd = new Map();
  const v3ByAddress = new Map();
  let probedCount = 0;
  for (let i = 0; i < nonzero.length; i += PROBE_BATCH) {
    if (Date.now() > deadline) {
      notes.push(`Time budget spent during V3 pricing after ${i} of ${nonzero.length} holdings attempted (${probedCount} priced on-chain); unprobed holdings were not priced on-chain.`);
      break;
    }
    const batch = nonzero.slice(i, i + PROBE_BATCH);
    const results = await Promise.allSettled(
      batch.map((h) => {
        // WETH cannot pool with itself (no WETH/WETH pool): price it at
        // the anchor directly so it ranks for a CoinGecko price + change.
        if (h.address.toLowerCase() === WETH.toLowerCase()) {
          return Promise.resolve({ price_usd: wethUsd, price_change_24h_pct: null, source: "uniswap-v3" });
        }
        return v3Price(h.address, h.decimals, wethUsd);
      }),
    );
    results.forEach((r, j) => {
      if (r.status !== "fulfilled" || r.value.error) return;
      const h = batch[j];
      probedCount++;
      v3ByAddress.set(h.address.toLowerCase(), r.value);
      approxUsd.set(h.address.toLowerCase(), h.balance * r.value.price_usd);
    });
  }
  // Holdings with no V3 pool get approx 0 (they sort last for CoinGecko).
  const ordered = [...nonzero].sort(
    (a, b) => (approxUsd.get(b.address.toLowerCase()) || 0) - (approxUsd.get(a.address.toLowerCase()) || 0),
  );

  // 5. CoinGecko for the largest holdings (authoritative price + 24h change).
  const cgByAddress = new Map();
  let cgRateLimited = false;
  const cgTargets = ordered.slice(0, CG_TOP_N);
  for (const h of cgTargets) {
    if (Date.now() > deadline) {
      notes.push("Time budget spent before all CoinGecko prices were fetched; remaining holdings keep their on-chain V3 price.");
      break;
    }
    const cg = await cgPriceByContract(h.address);
    await sleep(CG_DELAY_MS);
    if (cg.error === "coingecko_rate_limited") cgRateLimited = true;
    if (!cg.error) cgByAddress.set(h.address.toLowerCase(), cg);
  }
  if (cgRateLimited) {
    notes.push("CoinGecko rate-limited a call (free tier ~5-15/min); affected holdings keep their on-chain V3 price.");
  }

  // 6. Assemble holdings: CoinGecko price wins where available, else V3,
  // else unpriced (balance shown, value null).
  const holdings = [];
  const unpriced = [];
  for (const h of ordered) {
    const key = h.address.toLowerCase();
    const cg = cgByAddress.get(key);
    const v3 = v3ByAddress.get(key);
    if (cg) {
      holdings.push({
        address: h.address,
        symbol: h.symbol,
        balance: h.balance,
        price_usd: cg.price_usd,
        value_usd: h.balance * cg.price_usd,
        price_change_24h_pct: cg.price_change_24h_pct,
        source: "coingecko",
      });
    } else if (v3) {
      holdings.push({
        address: h.address,
        symbol: h.symbol,
        balance: h.balance,
        price_usd: v3.price_usd,
        value_usd: h.balance * v3.price_usd,
        price_change_24h_pct: null,
        source: "uniswap-v3",
      });
    } else {
      unpriced.push({ address: h.address, symbol: h.symbol, balance: h.balance });
    }
  }
  holdings.sort((a, b) => b.value_usd - a.value_usd);

  // ETH row, priced at the WETH anchor (ETH == WETH price).
  const ethValueUsd = ethBalance * wethUsd;
  // ETH row, priced at the WETH anchor (ETH == WETH price). Its 24h change
  // comes from CoinGecko's WETH price when WETH was CoinGecko-priced.
  const wethCg = cgByAddress.get(WETH.toLowerCase());
  const ethRow = ethBalance > 0 ? {
    address: "0x0000000000000000000000000000000000000000",
    symbol: "ETH",
    balance: ethBalance,
    price_usd: wethUsd,
    value_usd: ethValueUsd,
    price_change_24h_pct: wethCg && typeof wethCg.price_change_24h_pct === "number" ? wethCg.price_change_24h_pct : null,
    source: wethUsdSource === "coingecko" ? "coingecko" : "uniswap-v3",
  } : null;

  const pricedUsd = holdings.reduce((s, h) => s + h.value_usd, 0) + ethValueUsd;
  const totalUsd = pricedUsd; // unpriced holdings contribute unknown value, stated in notes
  const allRows = ethRow ? [ethRow, ...holdings] : holdings;

  // Value-weighted 24h change over holdings that HAVE a 24h change
  // (CoinGecko-priced only); coverage says how much of the total it spans.
  let changeNum = 0;
  let changeDen = 0;
  for (const r of allRows) {
    if (typeof r.price_change_24h_pct === "number") {
      changeNum += r.value_usd * r.price_change_24h_pct;
      changeDen += r.value_usd;
    }
  }
  const change24hPct = changeDen > 0 ? changeNum / changeDen : null;
  const changeCoveragePct = totalUsd > 0 ? (changeDen / totalUsd) * 100 : null;

  if (unpriced.length > 0) {
    notes.push(`${unpriced.length} holding(s) could not be priced (no Uniswap V3 pool with WETH and not listed on CoinGecko by contract); their balances are listed under unpriced and contribute $0 to the total, so the total is a lower bound.`);
  }
  notes.push(
    `Scanned ${TOKEN_LIST.length} tokens from the Uniswap Labs Default list (Base, 2026-11-30) plus native ETH. Holdings outside that list are not shown. ` +
    "Prices are live at call time. CoinGecko free tier allows one contract address per request and ~5-15 calls/min, so only the largest holdings get a CoinGecko price and 24h change; the rest are priced from on-chain Uniswap V3 slot0. " +
    "This reports balances and market prices; it is not investment advice, not a PnL statement (no cost basis), and does not promise any holding has value or can be sold.",
  );

  return {
    ok: true,
    service: "benjiworks-base-wallet-portfolio",
    price_usd: PRICE_USD,
    input: { wallet },
    wallet,
    eth: ethRow,
    holdings,
    unpriced,
    totals: {
      total_usd: totalUsd,
      priced_holdings_usd: pricedUsd,
      change_24h_pct: change24hPct,
      change_coverage_pct: changeCoveragePct,
    },
    counts: {
      tokens_scanned: TOKEN_LIST.length,
      nonzero_holdings: nonzero.length,
      priced: holdings.length,
      unpriced: unpriced.length,
    },
    notes,
  };
}

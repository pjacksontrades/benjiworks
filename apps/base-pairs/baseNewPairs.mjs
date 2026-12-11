// Base new-pair tracker — live on-chain data, no API keys.
// Scans Uniswap V2 Factory PairCreated + V3 Factory PoolCreated events on
// Base via free public RPC, then enriches each pair with token metadata
// (symbol/name/decimals) and reserves/liquidity read at the creation block.
//
// Hard lessons baked in (do not relearn):
// - eth_getLogs on publicnode caps at 20,000 results per query: chunks are
//   1,000 blocks, paged newest-first, and stop as soon as `limit` pairs
//   are found. Never scan a full 24h window when 20 pairs show up in 7h.
// - Base block time is 0.2s: 1 hour = ~18,000 blocks. Hex block numbers
//   are built with Number.toString(16), never hand-computed.
// - Free RPCs 429 and drop connections: every call retries with backoff
//   and fails over mainnet.base.org <-> base.publicnode.com. A chunk that
//   fails on both is recorded and skipped, never fatal to the whole call.
// - Archive eth_call works on mainnet.base.org but NOT on publicnode:
//   reserves/liquidity are read at the creation block on mainnet first,
//   and fall back to "latest" on publicnode.
// - Vercel serverless functions cap at 60s: the whole scan runs under a
//   45s budget; if it runs out, it returns what it found with a note.
const RPCS = ["https://mainnet.base.org", "https://base.publicnode.com"];
const V2_FACTORY = "0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f"; // Uniswap V2 Factory on Base (gov proposal #10)
const V3_FACTORY = "0x33128a8fC17869897dcE68Ed026d694621f6FDfD"; // Uniswap V3 Factory on Base (developers.uniswap.org)
const PAIR_CREATED = "0x0d3648bd0f6ba80134a33ba9275ac585d9d315f0ad8355cddefde31afa28d0e9";
const POOL_CREATED = "0x783cca1c0412dd0d695e784568c96da2e9c22ff989357a2e8b1d9b2b4e6b7118";
const BLOCKS_PER_HOUR = 18000; // 0.2s/block
const CHUNK_BLOCKS = 1000;
const CONCURRENCY = 6;
const TIME_BUDGET_MS = 45000;
const CALL_TIMEOUT_MS = 15000;

const SYMBOL_SEL = "0x95d89b41";
const NAME_SEL = "0x06fdde03";
const DECIMALS_SEL = "0x313ce567";
const GET_RESERVES_SEL = "0x0902f1ac";
const LIQUIDITY_SEL = "0x1a686502";

export const MAX_HOURS = 24;
export const DEFAULT_HOURS = 1;
export const MAX_LIMIT = 50;
export const DEFAULT_LIMIT = 20;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toHex = (n) => "0x" + n.toString(16);

async function fetchJson(url, body, timeoutMs = CALL_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "benjiworks-base-pairs/1.0" },
      body: JSON.stringify(body),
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
// { result } / { error } per call, in order. Falls back to per-call on
// transport failure so one bad batch never kills the enrichment.
async function rpcBatch(calls, rpcUrl = RPCS[0]) {
  const payload = calls.map((c, i) => ({ jsonrpc: "2.0", id: i + 1, method: c.method, params: c.params }));
  try {
    const out = await fetchJson(rpcUrl, payload, 20000);
    if (!Array.isArray(out)) throw new Error("batch did not return an array");
    const byId = new Map(out.map((r) => [r.id, r]));
    return calls.map((_, i) => {
      const r = byId.get(i + 1);
      if (!r) return { error: "missing in batch response" };
      if (r.error) return { error: r.error.message || "rpc error" };
      return { result: r.result };
    });
  } catch (e) {
    // Transport failed: retry the whole batch on the other RPC once.
    const other = rpcUrl === RPCS[0] ? RPCS[1] : RPCS[0];
    try {
      const out = await fetchJson(other, payload, 20000);
      if (!Array.isArray(out)) throw new Error("batch did not return an array");
      const byId = new Map(out.map((r) => [r.id, r]));
      return calls.map((_, i) => {
        const r = byId.get(i + 1);
        if (!r) return { error: "missing in batch response" };
        if (r.error) return { error: r.error.message || "rpc error" };
        return { result: r.result };
      });
    } catch {
      return calls.map(() => ({ error: String(e && e.message ? e.message : e) }));
    }
  }
}

function decodeStringReturn(hexData) {
  if (!hexData || typeof hexData !== "string" || hexData === "0x") return null;
  const clean = hexData.startsWith("0x") ? hexData.slice(2) : hexData;
  try {
    if (clean.length === 64) {
      // bytes32 return (old tokens): ASCII, trim trailing zeros.
      const buf = Buffer.from(clean, "hex");
      const s = buf.toString("utf8").replace(/\0+$/, "").trim();
      return s.length ? s : null;
    }
    if (clean.length >= 128) {
      const offset = parseInt(clean.slice(0, 64), 16);
      if (offset === 32) {
        const len = parseInt(clean.slice(64, 128), 16);
        if (len > 0 && len <= 1024) {
          const s = Buffer.from(clean.slice(128, 128 + len * 2), "hex").toString("utf8").trim();
          return s.length ? s : null;
        }
      }
    }
  } catch { /* fall through */ }
  return null;
}

function decodeUint256(hexData) {
  if (!hexData || typeof hexData !== "string" || hexData === "0x") return null;
  try {
    return BigInt(hexData).toString();
  } catch { return null; }
}

function decodeUint8(hexData) {
  if (!hexData || typeof hexData !== "string" || hexData === "0x") return null;
  try {
    const n = Number(BigInt(hexData));
    return Number.isSafeInteger(n) ? n : null;
  } catch { return null; }
}

function ageHuman(seconds) {
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return m ? `${h}h ${m}m ago` : `${h}h ago`;
}

// Scan one factory's events over [fromBlock, toBlock], newest-first,
// in 1000-block chunks, with CONCURRENCY workers. Stops issuing new
// chunks once `need` pairs are collected or the time budget is spent.
// Returns { logs, chunksScanned, chunksFailed }.
async function scanFactory(factory, topic0, fromBlock, toBlock, need, deadline, isV3) {
  const chunks = [];
  for (let end = toBlock; end >= fromBlock; end -= CHUNK_BLOCKS) {
    const start = Math.max(fromBlock, end - CHUNK_BLOCKS + 1);
    chunks.push({ from: start, to: end });
  }
  const logs = [];
  let chunksScanned = 0;
  let chunksFailed = 0;
  let idx = 0;
  const stop = () => logs.length >= need || Date.now() > deadline;

  async function worker() {
    while (idx < chunks.length && !stop()) {
      const chunk = chunks[idx++];
      try {
        const result = await rpcCall("eth_getLogs", [{
          fromBlock: toHex(chunk.from),
          toBlock: toHex(chunk.to),
          address: factory,
          topics: [topic0],
        }]);
        chunksScanned++;
        for (const log of result || []) {
          const blockNumber = parseInt(log.blockNumber, 16);
          const token0 = "0x" + log.topics[1].slice(-40);
          const token1 = "0x" + log.topics[2].slice(-40);
          if (isV3) {
            const fee = parseInt(log.topics[3], 16);
            const pool = "0x" + log.data.slice(-40);
            logs.push({ dex: "uniswap-v3", pair_address: pool, token0, token1, fee_tier: fee, block_number: blockNumber, tx_hash: log.transactionHash, log_index: parseInt(log.logIndex, 16) });
          } else {
            const pair = "0x" + log.data.slice(26, 66);
            logs.push({ dex: "uniswap-v2", pair_address: pair, token0, token1, block_number: blockNumber, tx_hash: log.transactionHash, log_index: parseInt(log.logIndex, 16) });
          }
        }
      } catch {
        chunksFailed++;
        chunksScanned++;
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  return { logs, chunksScanned, chunksFailed };
}

export async function checkBaseNewPairs(hoursInput, limitInput) {
  const started = Date.now();
  const deadline = started + TIME_BUDGET_MS;
  const hours = Number.isFinite(hoursInput) && hoursInput >= 1 && hoursInput <= MAX_HOURS
    ? Math.floor(hoursInput) : DEFAULT_HOURS;
  const limit = Number.isFinite(limitInput) && limitInput >= 1 && limitInput <= MAX_LIMIT
    ? Math.floor(limitInput) : DEFAULT_LIMIT;
  const notes = [];

  let latest;
  try {
    latest = parseInt(await rpcCall("eth_blockNumber", []), 16);
  } catch (e) {
    return { ok: false, error: `Base RPC unreachable from this server: ${e && e.message ? e.message : e}`, service: "benjiworks-base-pairs" };
  }
  const blocksBack = hours * BLOCKS_PER_HOUR;
  const fromBlock = Math.max(0, latest - blocksBack);
  const toBlock = latest;

  // Scan both factories in parallel (each stops early once `limit`
  // pairs are found on its own side); merge newest-first below.
  const [v3, v2] = await Promise.all([
    scanFactory(V3_FACTORY, POOL_CREATED, fromBlock, toBlock, limit, deadline, true),
    scanFactory(V2_FACTORY, PAIR_CREATED, fromBlock, toBlock, limit, deadline, false),
  ]);
  const chunksScanned = v3.chunksScanned + v2.chunksScanned;
  const chunksFailed = v3.chunksFailed + v2.chunksFailed;
  if (chunksFailed > 0) notes.push(`${chunksFailed} log chunk(s) failed on both public RPCs and were skipped; results may be incomplete.`);
  if (Date.now() > deadline) notes.push("Scan hit the 45s time budget and stopped early; results cover the newest blocks first.");

  const all = [...v3.logs, ...v2.logs]
    .sort((a, b) => (b.block_number - a.block_number) || (b.log_index - a.log_index))
    .slice(0, limit);

  if (all.length === 0) {
    return {
      ok: true,
      service: "benjiworks-base-pairs",
      price_usd: 0.05,
      input: { hours, limit },
      window: { hours, from_block: fromBlock, to_block: toBlock, blocks_scanned: toBlock - fromBlock + 1, chunks_scanned: chunksScanned, chunks_failed: chunksFailed },
      counts: { v2_pairs: 0, v3_pools: 0, total_found: 0, returned: 0 },
      pairs: [],
      notes: notes.concat([`No new Uniswap V2 pairs or V3 pools were created on Base in the last ${hours}h (${toBlock - fromBlock + 1} blocks). New-pair creation on Base is sparse — typically a few per hour, mostly V3.`]),
    };
  }

  // Enrichment, batched: token symbol/name/decimals for each token,
  // block timestamps, and reserves/liquidity read at the creation block
  // (archive eth_call on mainnet.base.org; falls back to latest).
  const tokens = new Map(); // address (lower) -> { address, symbol, name, decimals }
  for (const p of all) {
    for (const addr of [p.token0, p.token1]) {
      const key = addr.toLowerCase();
      if (!tokens.has(key)) tokens.set(key, { address: addr, symbol: null, name: null, decimals: null });
    }
  }
  const tokenAddrs = [...tokens.keys()];
  const metaCalls = [];
  for (const addr of tokenAddrs) {
    metaCalls.push({ method: "eth_call", params: [{ to: addr, data: SYMBOL_SEL }, "latest"] });
    metaCalls.push({ method: "eth_call", params: [{ to: addr, data: NAME_SEL }, "latest"] });
    metaCalls.push({ method: "eth_call", params: [{ to: addr, data: DECIMALS_SEL }, "latest"] });
  }
  const metaResults = [];
  for (let i = 0; i < metaCalls.length; i += 100) {
    metaResults.push(...await rpcBatch(metaCalls.slice(i, i + 100)));
  }
  tokenAddrs.forEach((addr, i) => {
    const t = tokens.get(addr);
    t.symbol = decodeStringReturn(metaResults[i * 3]?.result);
    t.name = decodeStringReturn(metaResults[i * 3 + 1]?.result);
    t.decimals = decodeUint8(metaResults[i * 3 + 2]?.result);
  });

  // Block timestamps, batched.
  const distinctBlocks = [...new Set(all.map((p) => p.block_number))];
  const blockCalls = distinctBlocks.map((b) => ({ method: "eth_getBlockByNumber", params: [toHex(b), false] }));
  const blockResults = [];
  for (let i = 0; i < blockCalls.length; i += 100) {
    blockResults.push(...await rpcBatch(blockCalls.slice(i, i + 100)));
  }
  const blockTs = new Map();
  distinctBlocks.forEach((b, i) => {
    const ts = blockResults[i]?.result?.timestamp;
    if (ts) blockTs.set(b, parseInt(ts, 16));
  });
  const nowSec = Math.floor(Date.now() / 1000);

  // Reserves (V2) / liquidity (V3) at the creation block; fallback latest.
  const liqCalls = all.map((p) => p.dex === "uniswap-v2"
    ? { method: "eth_call", params: [{ to: p.pair_address, data: GET_RESERVES_SEL }, toHex(p.block_number)] }
    : { method: "eth_call", params: [{ to: p.pair_address, data: LIQUIDITY_SEL }, toHex(p.block_number)] });
  let liqResults = [];
  for (let i = 0; i < liqCalls.length; i += 100) {
    liqResults.push(...await rpcBatch(liqCalls.slice(i, i + 100), RPCS[0]));
  }
  // Any creation-block read that failed: retry at latest (publicnode has
  // no archive eth_call, so latest is the honest fallback).
  const retryIdx = [];
  liqResults.forEach((r, i) => { if (r.error || !r.result || r.result === "0x") retryIdx.push(i); });
  if (retryIdx.length) {
    const retryCalls = retryIdx.map((i) => ({
      method: "eth_call",
      params: [{ to: all[i].pair_address, data: all[i].dex === "uniswap-v2" ? GET_RESERVES_SEL : LIQUIDITY_SEL }, "latest"],
    }));
    const retried = await rpcBatch(retryCalls, RPCS[1]);
    retryIdx.forEach((orig, j) => {
      liqResults[orig] = retried[j];
      all[orig]._liqAt = "latest";
    });
  }

  const pairs = all.map((p, i) => {
    const ts = blockTs.get(p.block_number);
    const ageSeconds = ts ? Math.max(0, nowSec - ts) : null;
    const out = {
      dex: p.dex,
      pair_address: p.pair_address,
      token0: tokens.get(p.token0.toLowerCase()),
      token1: tokens.get(p.token1.toLowerCase()),
      block_number: p.block_number,
      block_timestamp: ts || null,
      age_seconds: ageSeconds,
      age: ageSeconds !== null ? ageHuman(ageSeconds) : null,
      tx_hash: p.tx_hash,
    };
    if (p.dex === "uniswap-v3") out.fee_tier = p.fee_tier;
    const liq = liqResults[i];
    if (p.dex === "uniswap-v2") {
      const data = liq?.result;
      let reserve0 = null, reserve1 = null;
      if (data && typeof data === "string" && data.length >= 130) {
        reserve0 = decodeUint256("0x" + data.slice(2, 66));
        reserve1 = decodeUint256("0x" + data.slice(66, 130));
      }
      out.reserves = { reserve0, reserve1, reserves_block: p._liqAt === "latest" ? "latest" : p.block_number, reserves_at: p._liqAt === "latest" ? "latest" : "creation" };
    } else {
      out.liquidity = { liquidity: decodeUint256(liq?.result), liquidity_block: p._liqAt === "latest" ? "latest" : p.block_number, liquidity_at: p._liqAt === "latest" ? "latest" : "creation" };
    }
    return out;
  });

  return {
    ok: true,
    service: "benjiworks-base-pairs",
    price_usd: 0.05,
    input: { hours, limit },
    window: { hours, from_block: fromBlock, to_block: toBlock, blocks_scanned: toBlock - fromBlock + 1, chunks_scanned: chunksScanned, chunks_failed: chunksFailed },
    counts: {
      v2_pairs: all.filter((p) => p.dex === "uniswap-v2").length,
      v3_pools: all.filter((p) => p.dex === "uniswap-v3").length,
      total_found: all.length,
      returned: pairs.length,
    },
    pairs,
    notes: notes.concat([
      "Reserves/liquidity are read at the creation block where the archive RPC allows it, otherwise at latest — see reserves_at / liquidity_at per pair.",
      "New-pair creation on Base is sparse (a few per hour, mostly V3); an empty result for a 1h window is normal, not an error.",
    ]),
  };
}

// Base whale watcher — large USDC transfers on Base, live on-chain data.
// Scans Transfer events on the USDC contract (0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913)
// via free public Base RPC, filters to transfers >= min_usd, newest first.
// No API keys. Stdlib Node only (fetch + BigInt).
//
// Hard lessons baked in (do not relearn):
// - eth_getLogs on publicnode caps at 20,000 results per query. USDC is
//   HIGH volume (thousands of transfers per 1,000 blocks), so chunks are
//   500 blocks (not 1,000 like the pair tracker) and the scan stops as
//   soon as `limit` whale transfers are found. Never scan a full 24h
//   window when 20 whales show up in the first few chunks.
// - Base block time is 0.2s: 1 hour = ~18,000 blocks. Hex block numbers
//   are built with Number.toString(16), never hand-computed.
// - Free RPCs 429 and drop connections: every call retries with backoff
//   and fails over mainnet.base.org <-> base.publicnode.com. A chunk that
//   fails on both is recorded and skipped, never fatal to the whole call.
// - Vercel serverless functions cap at 60s: the whole scan runs under a
//   45s budget; if it runs out, it returns what it found with a note.
// - USDC has 6 decimals: amount_usd = value_atomic / 1e6. All value
//   comparisons use BigInt — never float math on atomic amounts.
const RPCS = ["https://mainnet.base.org", "https://base.publicnode.com"];
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"; // keccak256("Transfer(address,address,uint256)")
const BLOCKS_PER_HOUR = 18000; // 0.2s/block
const CHUNK_BLOCKS = 500; // USDC volume is high; 500 blocks keeps each eth_getLogs well under the 20k-result cap
const CONCURRENCY = 6;
const TIME_BUDGET_MS = 45000;
const CALL_TIMEOUT_MS = 15000;

export const MAX_HOURS = 24;
export const DEFAULT_HOURS = 1;
export const MAX_LIMIT = 50;
export const DEFAULT_LIMIT = 20;
export const MIN_MIN_USD = 1000;
export const DEFAULT_MIN_USD = 10000;
export const MAX_MIN_USD = 10000000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toHex = (n) => "0x" + n.toString(16);

async function fetchJson(url, body, timeoutMs = CALL_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "benjiworks-base-whale/1.0" },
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

function ageHuman(seconds) {
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return m ? `${h}h ${m}m ago` : `${h}h ago`;
}

// Scan USDC Transfer events over [fromBlock, toBlock], newest-first,
// in 500-block chunks, with CONCURRENCY workers. Stops issuing new
// chunks once `need` whale transfers are collected or the time budget
// is spent. Filtering to >= minAtomic happens client-side per log.
async function scanWhales(fromBlock, toBlock, minAtomic, need, deadline) {
  const chunks = [];
  for (let end = toBlock; end >= fromBlock; end -= CHUNK_BLOCKS) {
    const start = Math.max(fromBlock, end - CHUNK_BLOCKS + 1);
    chunks.push({ from: start, to: end });
  }
  const whales = [];
  let chunksScanned = 0;
  let chunksFailed = 0;
  let logsSeen = 0;
  let idx = 0;
  const stop = () => whales.length >= need || Date.now() > deadline;

  async function worker() {
    while (idx < chunks.length && !stop()) {
      const chunk = chunks[idx++];
      try {
        const result = await rpcCall("eth_getLogs", [{
          fromBlock: toHex(chunk.from),
          toBlock: toHex(chunk.to),
          address: USDC_BASE,
          topics: [TRANSFER_TOPIC],
        }]);
        chunksScanned++;
        for (const log of result || []) {
          logsSeen++;
          let value;
          try { value = BigInt(log.data); } catch { continue; }
          if (value < minAtomic) continue;
          const blockNumber = parseInt(log.blockNumber, 16);
          whales.push({
            from: "0x" + log.topics[1].slice(-40),
            to: "0x" + log.topics[2].slice(-40),
            amount_atomic: value.toString(),
            block_number: blockNumber,
            tx_hash: log.transactionHash,
            log_index: parseInt(log.logIndex, 16),
          });
        }
      } catch {
        chunksFailed++;
        chunksScanned++;
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  return { whales, chunksScanned, chunksFailed, logsSeen };
}

export async function checkBaseWhales(hoursInput, minUsdInput, limitInput) {
  const started = Date.now();
  const deadline = started + TIME_BUDGET_MS;
  const hours = Number.isFinite(hoursInput) && hoursInput >= 1 && hoursInput <= MAX_HOURS
    ? Math.floor(hoursInput) : DEFAULT_HOURS;
  const minUsd = Number.isFinite(minUsdInput) && minUsdInput >= MIN_MIN_USD && minUsdInput <= MAX_MIN_USD
    ? Math.floor(minUsdInput) : DEFAULT_MIN_USD;
  const limit = Number.isFinite(limitInput) && limitInput >= 1 && limitInput <= MAX_LIMIT
    ? Math.floor(limitInput) : DEFAULT_LIMIT;
  const minAtomic = BigInt(minUsd) * 1000000n;
  const notes = [];

  let latest;
  try {
    latest = parseInt(await rpcCall("eth_blockNumber", []), 16);
  } catch (e) {
    return { ok: false, error: `Base RPC unreachable from this server: ${e && e.message ? e.message : e}`, service: "benjiworks-base-whale" };
  }
  const blocksBack = hours * BLOCKS_PER_HOUR;
  const fromBlock = Math.max(0, latest - blocksBack);
  const toBlock = latest;

  const scan = await scanWhales(fromBlock, toBlock, minAtomic, limit, deadline);
  if (scan.chunksFailed > 0) notes.push(`${scan.chunksFailed} log chunk(s) failed on both public RPCs and were skipped; results may be incomplete.`);
  if (Date.now() > deadline) notes.push("Scan hit the 45s time budget and stopped early; results cover the newest blocks first.");

  const all = scan.whales
    .sort((a, b) => (b.block_number - a.block_number) || (b.log_index - a.log_index))
    .slice(0, limit);

  if (all.length === 0) {
    return {
      ok: true,
      service: "benjiworks-base-whale",
      price_usd: 0.05,
      input: { hours, min_usd: minUsd, limit },
      window: { hours, from_block: fromBlock, to_block: toBlock, blocks_scanned: toBlock - fromBlock + 1, chunks_scanned: scan.chunksScanned, chunks_failed: scan.chunksFailed, transfers_scanned: scan.logsSeen },
      counts: { transfers_found: 0, returned: 0 },
      transfers: [],
      notes: notes.concat([`No USDC transfers >= $${minUsd.toLocaleString("en-US")} on Base in the last ${hours}h (${toBlock - fromBlock + 1} blocks, ${scan.logsSeen.toLocaleString("en-US")} transfers scanned). Try a longer window or a lower min_usd (minimum $1,000).`]),
    };
  }

  // Block timestamps, batched.
  const distinctBlocks = [...new Set(all.map((t) => t.block_number))];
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

  const transfers = all.map((t) => {
    const ts = blockTs.get(t.block_number);
    const ageSeconds = ts ? Math.max(0, nowSec - ts) : null;
    const atomic = BigInt(t.amount_atomic);
    const amountUsd = Number(atomic) / 1e6;
    return {
      from: t.from,
      to: t.to,
      amount_usd: Math.round(amountUsd * 100) / 100,
      amount_atomic: t.amount_atomic,
      token: "USDC",
      tx_hash: t.tx_hash,
      block_number: t.block_number,
      block_timestamp: ts || null,
      age_seconds: ageSeconds,
      age: ageSeconds !== null ? ageHuman(ageSeconds) : null,
    };
  });

  return {
    ok: true,
    service: "benjiworks-base-whale",
    price_usd: 0.05,
    input: { hours, min_usd: minUsd, limit },
    window: { hours, from_block: fromBlock, to_block: toBlock, blocks_scanned: toBlock - fromBlock + 1, chunks_scanned: scan.chunksScanned, chunks_failed: scan.chunksFailed, transfers_scanned: scan.logsSeen },
    counts: { transfers_found: all.length, returned: transfers.length },
    transfers,
    notes: notes.concat([
      "Amounts are raw USDC Transfer events on Base, >= the requested min_usd. This reports what the chain shows — it does not identify who owns an address, and a large transfer is not a buy, a sell, or a signal.",
    ]),
  };
}

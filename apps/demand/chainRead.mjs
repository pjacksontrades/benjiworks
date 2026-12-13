// Base chain-read bundle — block number, gas price, address ETH+USDC
// balances, and tx lookup in one call. Free public Base RPC with
// fallback across three endpoints; no API key. Verified live
// 2026-12-12: base.publicnode.com, mainnet.base.org, 1rpc.io/base
// all answered eth_blockNumber + eth_gasPrice.
const RPCS = ["https://base.publicnode.com", "https://mainnet.base.org", "https://1rpc.io/base"];
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const CALL_TIMEOUT_MS = 10000;

export const PRICE_USD = 0.002;
export const DEFAULT_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // USDC contract

const isAddress = (s) => /^0x[0-9a-fA-F]{40}$/.test(s || "");
const isTxHash = (s) => /^0x[0-9a-fA-F]{64}$/.test(s || "");
// BigInt -> decimal string without bare BigInt division (build trap,
// see AGENTS.md 2026-11-30): route through Number for display values.
const weiToEth = (wei) => Number(BigInt(wei)) / 1e18;
const atomicToUsdc = (a) => Number(BigInt(a)) / 1e6;

async function rpcBatch(calls) {
  const payload = calls.map((c, i) => ({ jsonrpc: "2.0", id: i + 1, method: c.method, params: c.params }));
  let lastErr;
  for (const rpc of RPCS) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), CALL_TIMEOUT_MS);
      const res = await fetch(rpc, {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (!res.ok) throw new Error(`RPC ${rpc} HTTP ${res.status}`);
      const out = await res.json();
      const arr = Array.isArray(out) ? out : [out];
      const byId = new Map(arr.map((r) => [r.id, r]));
      return { rpc, results: calls.map((_, i) => byId.get(i + 1) || { error: { message: "missing result" } }) };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("all Base RPCs failed");
}

export async function chainRead(input = {}) {
  const address = input.address === undefined ? DEFAULT_ADDRESS : input.address;
  if (!isAddress(address)) return { ok: false, error: "address must be a Base address (0x + 40 hex)" };
  const txHash = input.tx_hash;
  if (txHash !== undefined && !isTxHash(txHash)) return { ok: false, error: "tx_hash must be 0x + 64 hex" };

  const balanceData = "0x70a08231" + "000000000000000000000000" + address.toLowerCase().slice(2);
  const calls = [
    { method: "eth_blockNumber", params: [] },
    { method: "eth_gasPrice", params: [] },
    { method: "eth_getBalance", params: [address, "latest"] },
    { method: "eth_call", params: [{ to: USDC_BASE, data: balanceData }, "latest"] },
  ];
  if (txHash) {
    calls.push({ method: "eth_getTransactionByHash", params: [txHash] });
    calls.push({ method: "eth_getTransactionReceipt", params: [txHash] });
  }
  const { rpc, results } = await rpcBatch(calls);
  const val = (i) => (results[i] && !results[i].error ? results[i].result : null);

  const report = {
    ok: true,
    chain: "base",
    chain_id: 8453,
    block_number: val(0) ? Number(BigInt(val(0))) : null,
    gas_price_gwei: val(1) ? Number(BigInt(val(1))) / 1e9 : null,
    address,
    eth_balance: val(2) ? weiToEth(val(2)) : null,
    usdc_balance: val(3) ? atomicToUsdc(val(3)) : null,
    source: rpc,
    read_at: new Date().toISOString(),
  };
  if (txHash) {
    const tx = val(4);
    const receipt = val(5);
    report.tx = tx
      ? {
          hash: txHash,
          found: true,
          from: tx.from,
          to: tx.to,
          value_eth: weiToEth(tx.value),
          block_number: tx.blockNumber ? Number(BigInt(tx.blockNumber)) : null,
          status: receipt ? (receipt.status === "0x1" ? "success" : "reverted") : "pending",
          gas_used: receipt ? Number(BigInt(receipt.gasUsed)) : null,
        }
      : { hash: txHash, found: false };
  }
  return report;
}

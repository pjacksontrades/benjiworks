// Data Format Converter — CSV <-> JSON, JSON lint, CSV normalize.
// Stdlib only. $0.05/call via the x402 paymentMiddleware (see server.mjs).
export const MAX_DATA_LEN = 2 * 1024 * 1024; // 2 MB

export const EXAMPLE_CSV = "sku,name,price\nA1,Widget,12.99\nA2,\"Gadget, Pro\",24.50\nA3,Thing,9.99\n";
export const EXAMPLE_JSON = JSON.stringify([
  { sku: "A1", name: "Widget", price: "12.99" },
  { sku: "A2", name: "Gadget, Pro", price: "24.50" },
  { sku: "A3", name: "Thing", price: "9.99" },
]);

const err = (msg, pos) => { const e = new Error(pos == null ? msg : `${msg} (at position ${pos})`); e.position = pos; return e; };

// RFC-4180-ish parser: quoted fields, embedded commas/newlines, "" escapes, CRLF.
export function parseCSV(text) {
  const rows = []; let row = [], field = "", q = false, i = 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') {
      if (field.length === 0) q = true; else field += c; // stray quote kept literally
    } else if (c === ',') { row.push(field); field = ""; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = "";
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  if (q) throw err("Malformed CSV: unterminated quoted field", i);
  if (field !== "" || row.length) { row.push(field); if (row.some((v) => v !== "")) rows.push(row); }
  return rows;
}

function dedupe(headers) {
  const seen = new Map();
  return headers.map((h) => {
    const k = h === "" ? "column" : h;
    const n = (seen.get(k) || 0) + 1; seen.set(k, n);
    return n === 1 ? k : `${k}_${n}`;
  });
}

function csvField(v) {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvToJson(text) {
  const rows = parseCSV(text);
  if (!rows.length) return { rows: [], columns: [], row_count: 0 };
  const columns = dedupe(rows[0]);
  const out = rows.slice(1).map((r) => {
    const o = {};
    columns.forEach((c, j) => { o[c] = j < r.length ? r[j] : ""; });
    return o;
  });
  return { rows: out, columns, row_count: out.length };
}

export function rowsToCsv(rows, columns) {
  const lines = [columns.map(csvField).join(",")];
  for (const r of rows) lines.push(columns.map((c) => csvField(r[c])).join(","));
  return lines.join("\n") + "\n";
}

function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    // One level only: a nested object at the top level is flattened to
    // dot keys; anything deeper is JSON-stringified, never recursed.
    if (!prefix && v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = Array.isArray(v) || (v && typeof v === "object") ? JSON.stringify(v) : v;
  }
  return out;
}

function parseJson(text) {
  try { return JSON.parse(text); }
  catch (e) {
    const m = /position (\d+)/.exec(e.message);
    throw err(`Invalid JSON: ${e.message}`, m ? Number(m[1]) : null);
  }
}

export function jsonToCsv(text) {
  const v = parseJson(text);
  const arr = Array.isArray(v) ? v : [v];
  const flat = arr.map((x) => (x && typeof x === "object" ? flatten(x) : { value: x }));
  const columns = [];
  for (const r of flat) for (const k of Object.keys(r)) if (!columns.includes(k)) columns.push(k);
  return { csv: rowsToCsv(flat, columns), columns, row_count: arr.length };
}

export function jsonLint(text) {
  return { pretty: JSON.stringify(parseJson(text), null, 2), valid: true };
}

// from/to: "csv" | "json". Returns { from, to, row_count, columns, result }.
export function convert(from, to, data) {
  if (from === "csv" && to === "json") {
    const r = csvToJson(data);
    return { from, to, row_count: r.row_count, columns: r.columns, result: r.rows };
  }
  if (from === "json" && to === "csv") {
    const r = jsonToCsv(data);
    return { from, to, row_count: r.row_count, columns: r.columns, result: r.csv };
  }
  if (from === "json" && to === "json") {
    const r = jsonLint(data);
    return { from, to, row_count: 1, columns: [], result: r.pretty };
  }
  if (from === "csv" && to === "csv") {
    const r = csvToJson(data);
    return { from, to, row_count: r.row_count, columns: r.columns, result: rowsToCsv(r.rows, r.columns) };
  }
  throw err(`Unsupported conversion: ${from} -> ${to}`);
}

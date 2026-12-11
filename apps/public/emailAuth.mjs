// Email auth: SPF, DMARC, DKIM, MX via node:dns/promises.
import { resolveMx, resolveTxt } from "node:dns/promises";

export const MAX_DOMAINS = 10;
export const MAX_DOMAIN_LEN = 253;
export const DNS_TIMEOUT_MS = 3000;
// gmail.com -> pass; example.invalid -> fail.
export const EXAMPLE_DOMAINS = ["gmail.com", "example.invalid"];
export const DKIM_SELECTORS = "default google selector1 selector2 mail smtp dkim mandrill mailgun sendgrid".split(" ");
const LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

export function validateHostname(raw) {
  const fail = (reason) => ({ valid: false, domain: null, reason });
  if (typeof raw !== "string") return fail("not a string");
  const domain = raw.trim().toLowerCase();
  if (!domain) return fail("empty domain");
  if (domain.length > MAX_DOMAIN_LEN) return fail("too long");
  if (!domain.includes(".")) return fail("no dot");
  if (domain.startsWith(".") || domain.endsWith(".")) return fail("edge dot");
  if (domain.includes("..")) return fail("double dot");
  for (const label of domain.split(".")) {
    if (label.length < 1 || label.length > 63) return fail("label length");
    if (!LABEL_RE.test(label)) return fail("label chars");
  }
  return { valid: true, domain, reason: null };
}
const txtStrings = (recs) => (recs || []).map((r) => (Array.isArray(r) ? r.join("") : String(r)));
const findTxt = (recs, prefix) => txtStrings(recs).find((t) => t.toLowerCase().startsWith(prefix));
const emptySpf = () => ({ present: false, record: null, mechanisms_count: 0, has_all: false, valid: false });
const emptyDmarc = () => ({ present: false, record: null, policy: null, pct: null, rua: null, valid: false });

export function parseSpf(records) {
  const rec = findTxt(records, "v=spf1");
  if (!rec) return emptySpf();
  const parts = rec.trim().split(/\s+/).slice(1);
  const last = parts[parts.length - 1] || "";
  return { present: true, record: rec, mechanisms_count: parts.length, has_all: /^[~+\-?]all$/.test(last), valid: true };
}
export function parseDmarc(records) {
  const rec = findTxt(records, "v=dmarc1");
  if (!rec) return emptyDmarc();
  const tags = {};
  for (const part of rec.split(";").slice(1)) { const [k, v] = part.split("=").map((s) => s.trim()); if (k) tags[k.toLowerCase()] = v; }
  const policy = tags.p || null;
  return { present: true, record: rec, policy, pct: tags.pct ? Number(tags.pct) : 100, rua: tags.rua || null, valid: policy !== null };
}
// pass = both valid; fail = neither present; else partial.
export function verdictFor({ spf, dmarc }) {  if (spf?.present && spf.valid && dmarc?.present && dmarc.valid) return "pass";
  if (!spf?.present && !dmarc?.present) return "fail";
  return "partial";
}
async function lookup(name, fn, timeoutMs) {
  try {
    const records = await Promise.race([fn(name), new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "ETIMEOUT" })), timeoutMs))]);
    return { ok: true, records: records || [], error: null };
  } catch (err) { return { ok: false, records: [], error: err?.code || "DNS_ERROR" }; }
}
async function checkOne(domain, timeoutMs) {
  const errors = [];
  const [txt, dmarcTxt, mx] = await Promise.all([lookup(domain, resolveTxt, timeoutMs), lookup(`_dmarc.${domain}`, resolveTxt, timeoutMs), lookup(domain, resolveMx, timeoutMs)]);
  for (const [label, r] of [["txt", txt], ["dmarc", dmarcTxt], ["mx", mx]]) if (!r.ok) errors.push(`${label}:${r.error}`);
  const spf = parseSpf(txt.records), dmarc = parseDmarc(dmarcTxt.records);
  const mxPresent = (mx.records || []).some((r) => r?.exchange && r.exchange !== ".");
  const found = [];
  await Promise.all(DKIM_SELECTORS.map(async (sel) => {
    const r = await lookup(`${sel}._domainkey.${domain}`, resolveTxt, timeoutMs);
    if (!r.ok) { if (r.error !== "ENOTFOUND" && r.error !== "ENODATA") errors.push(`dkim:${sel}:${r.error}`); return; }
    const recs = txtStrings(r.records);
    if (recs.length > 0) found.push({ selector: sel, record_present: true, looks_like_dkim: recs.some((t) => t.toLowerCase().startsWith("v=dkim1")) });
  }));
  const entry = { domain, valid_hostname: true, spf, dmarc, dkim: { selectors_found: found.sort((a, b) => a.selector.localeCompare(b.selector)), count: found.length }, mx_present: mxPresent, verdict: verdictFor({ spf, dmarc }) };
  if (errors.length) entry.dns_errors = errors;
  return entry;
}
const emptyResult = (domain, verdict) => ({ domain, valid_hostname: false, spf: emptySpf(), dmarc: emptyDmarc(), dkim: { selectors_found: [], count: 0 }, mx_present: false, verdict });
export async function checkEmailAuth(domains, opts = {}) {
  const list = Array.isArray(domains) ? domains : [];
  const timeoutMs = opts.dns_timeout_ms || DNS_TIMEOUT_MS;
  const parsed = list.map((raw) => ({ raw, v: validateHostname(raw) }));
  const unique = [...new Set(parsed.filter((p) => p.v.valid).map((p) => p.v.domain))];
  const byDomain = new Map();
  await Promise.all(unique.map(async (d) => byDomain.set(d, await checkOne(d, timeoutMs))));
  const results = parsed.map(({ raw, v }) => v.valid ? byDomain.get(v.domain) : emptyResult(typeof raw === "string" ? raw : String(raw ?? ""), "invalid_domain"));
  const counts = { total: results.length, pass: results.filter((r) => r.verdict === "pass").length, partial: results.filter((r) => r.verdict === "partial").length, fail: results.filter((r) => r.verdict === "fail").length, invalid_domain: results.filter((r) => r.verdict === "invalid_domain").length };
  return { results, counts };
}

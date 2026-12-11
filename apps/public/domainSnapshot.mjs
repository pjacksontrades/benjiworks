// Domain snapshot engine — plain functions, no paid APIs, no external services.
// DNS via node:dns/promises (A, AAAA, MX, NS, TXT, each with a short timeout);
// TLS certificate via a node:tls handshake to port 443 (reporting only — the
// certificate is never trusted here); root-page and robots.txt via HEAD.
// A failed lookup or handshake is recorded, never fatal to the whole call.
import { resolve4, resolve6, resolveMx, resolveNs, resolveTxt } from "node:dns/promises";
import { connect as tlsConnect } from "node:tls";

export const MAX_DOMAINS = 20;
export const MAX_DOMAIN_LEN = 253;
export const DNS_TIMEOUT_MS = 3000;
export const TLS_TIMEOUT_MS = 5000;
export const HTTP_TIMEOUT_MS = 5000;

// Documented example list: two live domains and one dead one (production
// network assumed). Live values (IPs, TLS days) change over time.
export const EXAMPLE_DOMAINS = [
  "example.com",
  "iana.org",
  "nonexistent-domain-xyz12345.invalid",
];

const USER_AGENT = "BenjiWorks-DomainSnapshot/1.0";
const LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

// Pure validation of a bare hostname. Returns { valid, domain, reason }.
export function validateHostname(raw) {
  const fail = (reason) => ({ valid: false, domain: null, reason });
  if (typeof raw !== "string") return fail("not a string");
  if (raw !== raw.trim()) return fail("leading/trailing whitespace");
  if (raw.length === 0) return fail("empty domain");
  if (raw.length > MAX_DOMAIN_LEN) return fail("exceeds 253 characters");
  if (raw.includes("://") || raw.includes("/") || raw.includes(":") || raw.includes("@") || /\s/.test(raw)) {
    return fail("must be a bare hostname, no scheme, path, port, or spaces");
  }
  if (raw.startsWith(".") || raw.endsWith(".")) return fail("starts/ends with a dot");
  if (raw.includes("..")) return fail("consecutive dots");
  const labels = raw.split(".");
  if (labels.length < 2) return fail("needs at least two labels");
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || !/^[A-Za-z]+$/.test(tld)) return fail("TLD must be at least 2 letters");
  for (const label of labels) {
    if (label.length < 1 || label.length > 63) return fail("label length out of range");
    if (!LABEL_RE.test(label)) return fail("label has disallowed characters");
  }
  return { valid: true, domain: raw.toLowerCase(), reason: null };
}

function withTimeout(promise, ms, code = "ETIMEOUT") {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(Object.assign(new Error("lookup timed out"), { code })), ms),
    ),
  ]);
}

function errCode(err) {
  if (!err) return "LOOKUP_ERROR";
  if (err.code) return String(err.code);
  return String(err.message || "LOOKUP_ERROR").slice(0, 120);
}

async function lookup(kind, domain) {
  try {
    switch (kind) {
      case "a": return { records: await withTimeout(resolve4(domain), DNS_TIMEOUT_MS), error: null };
      case "aaaa": return { records: await withTimeout(resolve6(domain), DNS_TIMEOUT_MS), error: null };
      case "mx": {
        const recs = await withTimeout(resolveMx(domain), DNS_TIMEOUT_MS);
        return { records: (recs || []).map((r) => ({ exchange: r.exchange, priority: r.priority })), error: null };
      }
      case "ns": return { records: await withTimeout(resolveNs(domain), DNS_TIMEOUT_MS), error: null };
      case "txt": {
        const recs = await withTimeout(resolveTxt(domain), DNS_TIMEOUT_MS);
        return { records: (recs || []).map((chunks) => chunks.join("")), error: null };
      }
      default: return { records: [], error: "UNKNOWN_KIND" };
    }
  } catch (err) {
    return { records: [], error: errCode(err) };
  }
}

// TLS handshake to port 443, reporting only. rejectUnauthorized is false
// on purpose: an expired or self-signed cert is data to report, not a reason
// to refuse the handshake. The cert is never trusted for anything.
// opts.tls_host / opts.tls_port exist only so the handshake can be tested
// against a local server; production always uses the domain on 443.
function checkTls(domain, opts = {}) {
  const host = opts.tls_host || domain;
  const port = opts.tls_port || 443;
  return new Promise((resolve) => {
    const done = (result) => resolve(result);
    let socket;
    const timer = setTimeout(() => {
      if (socket) socket.destroy();
      done({ tls: null, tls_error: "timeout" });
    }, TLS_TIMEOUT_MS);
    timer.unref?.();
    try {
      socket = tlsConnect({
        host,
        port,
        servername: domain,
        rejectUnauthorized: false,
        timeout: TLS_TIMEOUT_MS,
      });
    } catch (err) {
      clearTimeout(timer);
      return done({ tls: null, tls_error: errCode(err) });
    }
    socket.once("error", (err) => {
      clearTimeout(timer);
      done({ tls: null, tls_error: errCode(err) });
    });
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      try {
        const cert = socket.getPeerCertificate(true) || {};
        const validTo = cert.valid_to ? new Date(cert.valid_to).getTime() : NaN;
        const validFrom = cert.valid_from ? new Date(cert.valid_from).getTime() : NaN;
        const issuer = cert.issuer || {};
        const tls = {
          present: true,
          days_remaining: Number.isFinite(validTo) ? Math.floor((validTo - Date.now()) / 86400000) : null,
          issuer: issuer.CN || issuer.O || null,
          valid_from: cert.valid_from || null,
          valid_to: cert.valid_to || null,
        };
        socket.destroy();
        done({ tls, tls_error: null });
      } catch (err) {
        socket.destroy();
        done({ tls: null, tls_error: errCode(err) });
      }
    });
  });
}

async function headStatus(url) {
  try {
    const res = await fetch(url, {
      method: "HEAD",
      redirect: "follow",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      headers: { "User-Agent": USER_AGENT, Accept: "*/*" },
    });
    return { status: res.status, server: res.headers.get("server") || null, error: null };
  } catch (err) {
    return { status: null, server: null, error: errCode(err) };
  }
}

async function checkOneDomain(raw, opts = {}) {
  const base = {
    domain: raw, a: [], aaaa: [], mx: [], ns: [], txt: [],
    tls: null, http_status: null, server_header: null, robots_txt: false,
  };
  const v = validateHostname(raw);
  if (!v.valid) {
    return { ...base, error: v.reason };
  }
  const domain = v.domain;
  const [a, aaaa, mx, ns, txt, tlsRes, rootRes] = await Promise.all([
    lookup("a", domain),
    lookup("aaaa", domain),
    lookup("mx", domain),
    lookup("ns", domain),
    lookup("txt", domain),
    checkTls(domain, opts),
    headStatus(`https://${domain}/`),
  ]);
  let robotsTxt = false;
  if (rootRes.status !== null) {
    const robots = await headStatus(`https://${domain}/robots.txt`);
    robotsTxt = robots.status !== null && robots.status >= 200 && robots.status < 300;
  }
  const entry = {
    domain,
    a: a.records,
    aaaa: aaaa.records,
    mx: mx.records,
    ns: ns.records,
    txt: txt.records,
    tls: tlsRes.tls,
    http_status: rootRes.status,
    server_header: rootRes.server,
    robots_txt: robotsTxt,
  };
  const dnsErrors = {};
  for (const [kind, res] of [["a", a], ["aaaa", aaaa], ["mx", mx], ["ns", ns], ["txt", txt]]) {
    if (res.error) dnsErrors[kind] = res.error;
  }
  if (Object.keys(dnsErrors).length) entry.dns_errors = dnsErrors;
  if (tlsRes.tls_error) entry.tls_error = tlsRes.tls_error;
  if (rootRes.error) entry.http_error = rootRes.error;
  return entry;
}

// Main entry: snapshot a list of domains. Returns
// { results: [{ domain, a, aaaa, mx, ns, txt, tls, http_status,
//               server_header, robots_txt, dns_errors?, tls_error?,
//               http_error?, error? (invalid hostname only) }],
//   counts: { total, valid, invalid, tls_present, tls_expiring_soon,
//             http_ok, robots_txt_present },
//   notes: [...] }
export async function checkDomainSnapshot(domains, opts = {}) {
  const list = Array.isArray(domains) ? domains : [];
  const results = await Promise.all(list.map((d) => checkOneDomain(typeof d === "string" ? d : String(d ?? ""), opts)));
  const counts = {
    total: results.length,
    valid: results.filter((r) => !r.error).length,
    invalid: results.filter((r) => r.error).length,
    tls_present: results.filter((r) => r.tls && r.tls.present).length,
    tls_expiring_soon: results.filter((r) => r.tls && r.tls.days_remaining !== null && r.tls.days_remaining >= 0 && r.tls.days_remaining <= 30).length,
    http_ok: results.filter((r) => r.http_status !== null && r.http_status >= 200 && r.http_status < 300).length,
    robots_txt_present: results.filter((r) => r.robots_txt).length,
  };
  const notes = [
    "This is a snapshot only. It changes nothing and decides nothing; every finding needs a human look before any action.",
    "DNS lookups, the TLS handshake, and the HTTP HEAD requests run in parallel per domain; a failed lookup is recorded, not fatal.",
    "The TLS handshake reports the certificate as presented; it never trusts it, and an expired or self-signed cert is reported, not refused.",
    "http_status comes from a HEAD request to the domain root; robots_txt is true only when /robots.txt answers 2xx.",
    "IP addresses, TLS expiry, and headers are live at call time and change over time.",
  ];
  return { results, counts, notes };
}

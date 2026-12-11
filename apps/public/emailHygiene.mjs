// Email hygiene engine — plain functions, no paid APIs, no external services.
// Syntax per RFC 5321/5322-ish rules; MX via node:dns/promises with a short
// timeout; disposable-domain and role-address flags from small built-in lists.
// A domain with no MX record is flagged no_mx (no A-record fallback).
// DNS failures are reported, never hidden: mx_found=false plus mx_error.
import { resolveMx } from "node:dns/promises";

export const MAX_EMAILS = 100;
export const MAX_EMAIL_LEN = 254;
export const MX_TIMEOUT_MS = 3000;

// Documented example list: one of each verdict (production DNS assumed).
// jane.doe@gmail.com -> valid; not-an-email -> invalid_syntax;
// user@example.invalid -> no_mx; temp@mailinator.com -> disposable;
// support@gmail.com -> role_address.
export const EXAMPLE_EMAILS = [
  "jane.doe@gmail.com",
  "not-an-email",
  "user@example.invalid",
  "temp@mailinator.com",
  "support@gmail.com",
];

// Small built-in disposable-domain list. Not exhaustive — a domain absent
// here is "not known-disposable", never "proven real".
const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com",
  "guerrillamail.com",
  "temp-mail.org",
  "10minutemail.com",
  "yopmail.com",
  "sharklasers.com",
  "getnada.com",
  "trashmail.com",
  "tempmail.com",
  "maildrop.cc",
  "throwawaymail.com",
  "fakeinbox.com",
  "dispostable.com",
  "mintemail.com",
  "spamgourmet.com",
  "mailnesia.com",
]);

// Shared-inbox local parts. Deliverable, but not a single person.
const ROLE_LOCALS = new Set([
  "admin", "administrator", "support", "info", "contact", "hello",
  "sales", "marketing", "abuse", "postmaster", "webmaster", "hostmaster",
  "noc", "security", "help", "service", "team", "office", "billing",
  "legal", "privacy", "careers", "jobs", "press", "media", "feedback",
  "noreply", "no-reply", "donotreply", "do-not-reply", "mailer-daemon",
  "root", "sysadmin", "it", "hr", "enquiries", "inquiries",
]);

const LOCAL_RE = /^[A-Za-z0-9.!#$%&'*+\-/=?^_`{|}~]+$/;
const LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

// Pure syntax check. Returns { valid_syntax, local, domain, reason }.
// local/domain are set only when valid_syntax is true; domain is lowercased.
export function checkEmailSyntax(email) {
  const fail = (reason) => ({ valid_syntax: false, local: null, domain: null, reason });
  if (typeof email !== "string") return fail("not a string");
  if (email !== email.trim()) return fail("leading/trailing whitespace");
  if (email.length === 0) return fail("empty address");
  if (email.length > MAX_EMAIL_LEN) return fail("exceeds 254 characters");
  const atCount = (email.match(/@/g) || []).length;
  if (atCount !== 1) return fail("must contain exactly one @");
  const [local, domain] = email.split("@");
  if (!local) return fail("empty local part");
  if (local.length > 64) return fail("local part exceeds 64 characters");
  if (!LOCAL_RE.test(local)) return fail("local part has disallowed characters");
  if (local.startsWith(".") || local.endsWith(".")) return fail("local part starts/ends with a dot");
  if (local.includes("..")) return fail("local part has consecutive dots");
  if (!domain) return fail("empty domain");
  if (domain.length > 253) return fail("domain exceeds 253 characters");
  if (!domain.includes(".")) return fail("domain has no dot");
  if (domain.startsWith(".") || domain.endsWith(".")) return fail("domain starts/ends with a dot");
  if (domain.includes("..")) return fail("domain has consecutive dots");
  const labels = domain.split(".");
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || !/^[A-Za-z]+$/.test(tld)) return fail("TLD must be at least 2 letters");
  for (const label of labels) {
    if (label.length < 1 || label.length > 63) return fail("domain label length out of range");
    if (!LABEL_RE.test(label)) return fail("domain label has disallowed characters");
  }
  return { valid_syntax: true, local, domain: domain.toLowerCase(), reason: null };
}

export function isDisposableDomain(domain) {
  const d = String(domain || "").toLowerCase();
  if (DISPOSABLE_DOMAINS.has(d)) return true;
  for (const base of DISPOSABLE_DOMAINS) {
    if (d.endsWith("." + base)) return true;
  }
  return false;
}

export function isRoleAddress(local) {
  return ROLE_LOCALS.has(String(local || "").toLowerCase());
}

// Pure verdict from the four flags, so the decision table is unit-testable
// without DNS. Priority: syntax > disposable > no MX > role > valid.
export function verdictFor({ valid_syntax, mx_found, disposable, role }) {
  if (!valid_syntax) return "invalid_syntax";
  if (disposable) return "disposable";
  if (!mx_found) return "no_mx";
  if (role) return "role_address";
  return "valid";
}

async function lookupMx(domain, timeoutMs = MX_TIMEOUT_MS) {
  try {
    const records = await Promise.race([
      resolveMx(domain),
      new Promise((_, reject) =>
        setTimeout(() => reject(Object.assign(new Error("MX lookup timed out"), { code: "ETIMEOUT" })), timeoutMs),
      ),
    ]);
    // A null-MX record (exchange ".", RFC 7505) means the domain takes no mail.
    const real = (records || []).filter((r) => r && r.exchange && r.exchange !== ".");
    return { mx_found: real.length > 0, mx_error: null };
  } catch (err) {
    return { mx_found: false, mx_error: err && err.code ? String(err.code) : "DNS_ERROR" };
  }
}

// Main entry: check a list of addresses. Returns
// { results: [{ email, valid_syntax, mx_found, disposable, role, verdict,
//               mx_error? (only when the DNS lookup itself errored),
//               syntax_reason? (only when syntax is invalid) }],
//   counts: { total, valid, invalid_syntax, no_mx, disposable, role_address },
//   notes: [...] }
export async function checkEmailHygiene(emails, opts = {}) {
  const list = Array.isArray(emails) ? emails : [];
  const timeoutMs = opts.mx_timeout_ms || MX_TIMEOUT_MS;

  // Syntax first (pure), then one MX lookup per unique valid domain,
  // in parallel so the wall time stays near a single timeout.
  const parsed = list.map((raw) => {
    const email = typeof raw === "string" ? raw : String(raw ?? "");
    return { email, syn: checkEmailSyntax(email) };
  });
  const domains = [...new Set(parsed.filter((p) => p.syn.valid_syntax).map((p) => p.syn.domain))];
  const mxByDomain = new Map();
  await Promise.all(
    domains.map(async (d) => mxByDomain.set(d, await lookupMx(d, timeoutMs))),
  );

  const results = parsed.map(({ email, syn }) => {
    let mx_found = false;
    let mx_error = null;
    let disposable = false;
    let role = false;
    if (syn.valid_syntax) {
      const mx = mxByDomain.get(syn.domain) || { mx_found: false, mx_error: "DNS_ERROR" };
      mx_found = mx.mx_found;
      mx_error = mx.mx_error;
      disposable = isDisposableDomain(syn.domain);
      role = isRoleAddress(syn.local);
    }
    const verdict = verdictFor({ valid_syntax: syn.valid_syntax, mx_found, disposable, role });
    const entry = { email, valid_syntax: syn.valid_syntax, mx_found, disposable, role, verdict };
    if (mx_error) entry.mx_error = mx_error;
    if (!syn.valid_syntax && syn.reason) entry.syntax_reason = syn.reason;
    return entry;
  });

  const counts = {
    total: results.length,
    valid: results.filter((r) => r.verdict === "valid").length,
    invalid_syntax: results.filter((r) => r.verdict === "invalid_syntax").length,
    no_mx: results.filter((r) => r.verdict === "no_mx").length,
    disposable: results.filter((r) => r.verdict === "disposable").length,
    role_address: results.filter((r) => r.verdict === "role_address").length,
  };
  const dnsErrors = [...new Set(results.filter((r) => r.mx_error).map((r) => r.mx_error))];
  const notes = [
    "This is a hygiene screen only. It changes nothing and decides nothing; every flag needs a human decision before the list is used.",
    "MX lookups use live DNS at call time; a domain with no MX record is flagged no_mx (no A-record fallback).",
    "Role addresses are deliverable shared inboxes, flagged because they are not a single person.",
    "Disposable domains are matched against a small built-in list; a domain absent from it is 'not known-disposable', never 'proven real'.",
  ];
  if (dnsErrors.length) {
    notes.push(
      `MX lookup failed for some domains (DNS error: ${dnsErrors.join(", ")}); those are reported mx_found=false, not proven no-MX.`,
    );
  }
  return { results, counts, notes };
}

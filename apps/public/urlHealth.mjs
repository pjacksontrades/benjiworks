// URL health engine — plain functions, no paid APIs, no external services.
// HEAD first (fall back to GET on 405/501), manual redirect following (max 5),
// 5 s timeout per hop, response bodies capped — only status, headers, timing
// and a short text snippet are ever returned, never full body content.
// Non-http(s) URLs and obviously private/reserved hosts are rejected without
// fetching. Failures are reported per URL, never fatal to the whole call.
export const MAX_URLS = 50;
export const MAX_URL_LEN = 2048;
export const FETCH_TIMEOUT_MS = 5000;
export const MAX_REDIRECTS = 5;
export const MAX_BODY_BYTES = 65536;
export const SNIPPET_MAX = 200;

// Documented example list: one of each verdict (production network assumed).
// example.com -> ok; its unknown path -> client_error;
// httpbin.org/redirect/6 -> redirect (exceeds the 5-redirect cap);
// not-a-url -> invalid_url; .invalid domain -> unreachable.
export const EXAMPLE_URLS = [
  "https://example.com",
  "https://example.com/this-page-does-not-exist",
  "https://httpbin.org/redirect/6",
  "not-a-url",
  "https://nonexistent-domain-xyz12345.invalid",
];

const USER_AGENT = "BenjiWorks-UrlHealth/1.0";

function isPrivateIpv4(hostname) {
  const parts = hostname.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d+$/.test(p) && Number(p) <= 255)) return false;
  const [a, b] = parts.map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

function isPrivateHostname(hostname) {
  const h = String(hostname || "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h === "0.0.0.0" || h === "::1" || h === "[::1]") return true;
  if (isPrivateIpv4(h)) return true;
  // IPv6 literals (URL.hostname strips brackets): loopback, link-local, ULA.
  if (h.includes(":")) {
    const v = h.replace(/^::ffff:/, "");
    if (v === "::1" || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb")) return true;
    if (v.startsWith("fc") || v.startsWith("fd")) return true;
  }
  return false;
}

// Pure validation. Returns { valid, url (normalized href), reason }.
export function validateUrl(raw) {
  const fail = (reason) => ({ valid: false, url: null, reason });
  if (typeof raw !== "string") return fail("not a string");
  if (raw !== raw.trim()) return fail("leading/trailing whitespace");
  if (raw.length === 0) return fail("empty URL");
  if (raw.length > MAX_URL_LEN) return fail("exceeds 2048 characters");
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return fail("not a parseable URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return fail("only http(s) URLs are checked");
  }
  if (!parsed.hostname) return fail("missing hostname");
  if (isPrivateHostname(parsed.hostname)) return fail("private/reserved host");
  return { valid: true, url: parsed.href, reason: null };
}

// Pure verdict from a final HTTP status.
export function verdictForStatus(status) {
  if (status >= 200 && status < 300) return "ok";
  if (status >= 300 && status < 400) return "redirect";
  if (status >= 400 && status < 500) return "client_error";
  if (status >= 500 && status < 600) return "server_error";
  return "unreachable";
}

function timeoutSignal(ms = FETCH_TIMEOUT_MS) {
  return AbortSignal.timeout(ms);
}

async function readSnippet(res) {
  try {
    const contentType = res.headers.get("content-type") || "";
    if (!res.body) return null;
    const reader = res.body.getReader();
    const { value } = await reader.read();
    await reader.cancel().catch(() => {});
    if (!value || value.length === 0) return null;
    const isText = /^(text\/|application\/(json|xml|xhtml\+xml))/.test(contentType);
    if (!isText) return null;
    const text = new TextDecoder("utf-8", { fatal: false }).decode(value.subarray(0, SNIPPET_MAX));
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

// Follow redirects manually with one method. Returns the final hop info.
async function fetchChain(startUrl, method) {
  let current = startUrl;
  let redirects = 0;
  const started = Date.now();
  let res = null;
  for (;;) {
    res = await fetch(current, {
      method,
      redirect: "manual",
      signal: timeoutSignal(),
      headers: { "User-Agent": USER_AGENT, Accept: "*/*" },
    });
    const status = res.status;
    if (status >= 300 && status < 400) {
      const location = res.headers.get("location");
      if (!location || redirects >= MAX_REDIRECTS) {
        return { res, redirects, ms: Date.now() - started, finalUrl: current, stoppedOnRedirect: true };
      }
      let next;
      try {
        next = new URL(location, current).href;
      } catch {
        return { res, redirects, ms: Date.now() - started, finalUrl: current, stoppedOnRedirect: true };
      }
      if (!next.startsWith("http://") && !next.startsWith("https://")) {
        return { res, redirects, ms: Date.now() - started, finalUrl: current, stoppedOnRedirect: true };
      }
      current = next;
      redirects++;
      continue;
    }
    return { res, redirects, ms: Date.now() - started, finalUrl: current, stoppedOnRedirect: false };
  }
}

function errorCode(err) {
  if (!err) return "FETCH_ERROR";
  if (err.name === "TimeoutError" || err.name === "AbortError") return "timeout";
  if (err.cause && err.cause.code) return String(err.cause.code);
  if (err.code) return String(err.code);
  return String(err.message || "FETCH_ERROR").slice(0, 120);
}

async function checkOneUrl(raw) {
  const started = Date.now();
  const base = { url: raw, ok: false, status: null, final_url: null, redirects: 0, ms: 0, content_type: null, error: null, verdict: "unreachable" };
  const v = validateUrl(raw);
  if (!v.valid) {
    return { ...base, error: v.reason, verdict: "invalid_url" };
  }
  let chain;
  try {
    chain = await fetchChain(v.url, "HEAD");
    // Some servers reject HEAD: fall back to a capped GET on the first hop.
    if ((chain.res.status === 405 || chain.res.status === 501) && chain.redirects === 0) {
      chain = await fetchChain(v.url, "GET");
    }
  } catch (err) {
    return { ...base, url: v.url, final_url: v.url, ms: Date.now() - started, error: errorCode(err), verdict: "unreachable" };
  }
  const { res, redirects, ms, finalUrl, stoppedOnRedirect } = chain;
  const verdict = stoppedOnRedirect ? "redirect" : verdictForStatus(res.status);
  let snippet = null;
  // Only read a body for a GET fallback; HEAD has none by definition.
  if (res.status !== 405 && res.status !== 501) {
    snippet = await readSnippet(res);
  }
  const entry = {
    url: v.url,
    ok: verdict === "ok",
    status: res.status,
    final_url: finalUrl,
    redirects,
    ms,
    content_type: res.headers.get("content-type") || null,
    error: stoppedOnRedirect ? "redirect limit reached" : null,
    verdict,
  };
  if (snippet) entry.snippet = snippet;
  return entry;
}

// Main entry: check a list of URLs. Returns
// { results: [{ url, ok, status, final_url, redirects, ms, content_type,
//               error, verdict, snippet? (short text only) }],
//   counts: { total, ok, redirect, client_error, server_error, unreachable,
//             invalid_url },
//   notes: [...] }
export async function checkUrlHealth(urls) {
  const list = Array.isArray(urls) ? urls : [];
  const results = await Promise.all(list.map((u) => checkOneUrl(typeof u === "string" ? u : String(u ?? ""))));
  const counts = {
    total: results.length,
    ok: results.filter((r) => r.verdict === "ok").length,
    redirect: results.filter((r) => r.verdict === "redirect").length,
    client_error: results.filter((r) => r.verdict === "client_error").length,
    server_error: results.filter((r) => r.verdict === "server_error").length,
    unreachable: results.filter((r) => r.verdict === "unreachable").length,
    invalid_url: results.filter((r) => r.verdict === "invalid_url").length,
  };
  const notes = [
    "This is a health screen only. It changes nothing and decides nothing; a non-2xx result needs a human look before any action.",
    "HEAD is tried first and falls back to a capped GET when a server rejects HEAD; response bodies are never returned beyond a short text snippet.",
    "Redirects are followed manually, at most 5 hops; a chain that is still redirecting after 5 hops is reported as redirect.",
    "Non-http(s) URLs and private/reserved hosts are rejected without fetching.",
    "Each fetch hop has a 5-second timeout; a hop that times out is reported unreachable, not retried.",
  ];
  return { results, counts, notes };
}

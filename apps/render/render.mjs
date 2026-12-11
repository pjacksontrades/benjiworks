// JS-rendered page extraction engine for BenjiWorks Render.
// Real headless Chromium via puppeteer-core + @sparticuz/chromium.
// No network calls of its own except the browser's navigation.
// Rejects non-http(s) URLs and private/reserved hosts WITHOUT fetching.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import puppeteer from "puppeteer-core";
import chromium from "@sparticuz/chromium";

export const EXAMPLE_URL = "https://example.com";
export const MAX_URL_LEN = 2048;
export const MAX_CHARS_DEFAULT = 20000;
export const MAX_CHARS_CAP = 100000;
export const RENDER_TIMEOUT_MS = 30000;
// Batch render: max URLs per call, and the stop-starting-new-pages reserve.
export const BATCH_MAX_URLS = 5;
export const BATCH_DEADLINE_RESERVE_MS = 3000;
// Screenshot: stay under Vercel's 4.5 MB response cap; clip absurdly tall
// full-page captures so one pathological page cannot blow the cap.
export const SCREENSHOT_MAX_BYTES = 4200000;
export const SCREENSHOT_MAX_FULL_HEIGHT = 30000;

const BLOCKED_HOST_SUFFIXES = [
  ".localhost", ".local", ".internal", ".intranet", ".lan", ".home", ".corp",
];
const BLOCKED_HOSTS = new Set(["localhost", "metadata.google.internal"]);

// IPv4 private / reserved ranges as [base, mask] pairs.
const PRIVATE_V4 = [
  [0x00000000, 0xff000000], // 0.0.0.0/8 "this" network
  [0x0a000000, 0xff000000], // 10.0.0.0/8
  [0x7f000000, 0xff000000], // 127.0.0.0/8 loopback
  [0xa9fe0000, 0xffff0000], // 169.254.0.0/16 link-local
  [0xac100000, 0xfff00000], // 172.16.0.0/12
  [0xc0a80000, 0xffff0000], // 192.168.0.0/16
  [0xc0000200, 0xffffff00], // 192.0.2.0/24 TEST-NET-1
  [0xc6336400, 0xffffff00], // 198.51.100.0/24 TEST-NET-2
  [0xcb007100, 0xffffff00], // 203.0.113.0/24 TEST-NET-3
  [0xe0000000, 0xf0000000], // 224.0.0.0/4 multicast
  [0xf0000000, 0xf0000000], // 240.0.0.0/4 reserved
];

function ipv4ToInt(ip) {
  const p = ip.split(".").map(Number);
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

function isPrivateIpLiteral(ip) {
  const kind = isIP(ip);
  if (kind === 4) {
    const n = ipv4ToInt(ip);
    return PRIVATE_V4.some(([base, mask]) => (n & mask) >>> 0 === base);
  }
  if (kind === 6) {
    const h = ip.toLowerCase();
    // ::1, :: (unspecified), fe80::/10 link-local, fc00::/7 unique-local,
    // ff00::/8 multicast, ::ffff:0:0/96 (IPv4-mapped — checked as v4 below).
    if (h === "::1" || h === "::" || h.startsWith("fe8") || h.startsWith("fe9") ||
        h.startsWith("fea") || h.startsWith("feb") || h.startsWith("fc") ||
        h.startsWith("fd") || h.startsWith("ff")) return true;
    const m = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (m) return isPrivateIpLiteral(m[1]);
    return false;
  }
  return false;
}

function isBlockedHostname(hostname) {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (BLOCKED_HOSTS.has(h)) return true;
  return BLOCKED_HOST_SUFFIXES.some((s) => h.endsWith(s));
}

/** Validate the URL string. Returns { ok, url } or { ok: false, reason }. */
export function validateUrl(raw) {
  if (typeof raw !== "string" || raw.length === 0) {
    return { ok: false, reason: "url is required" };
  }
  if (raw.length > MAX_URL_LEN) {
    return { ok: false, reason: `url exceeds the ${MAX_URL_LEN}-character limit` };
  }
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: "url is not a valid absolute URL" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, reason: "only http(s) URLs are accepted" };
  }
  if (!u.hostname) return { ok: false, reason: "url has no hostname" };
  // URL.hostname keeps IPv6 brackets ("[::1]") — strip them before any
  // IP/hostname check, or isIP() returns 0 and the literal slips through.
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isBlockedHostname(host)) {
    return { ok: false, reason: `host "${host}" is private or reserved` };
  }
  if (isIP(host) !== 0 && isPrivateIpLiteral(host)) {
    return { ok: false, reason: `host "${host}" is a private or reserved IP` };
  }
  return { ok: true, url: u.toString(), hostname: host };
}

/**
 * DNS pre-check: resolve the hostname and refuse if every resolved address
 * is private/reserved. A lookup FAILURE is best-effort, not a block — the
 * browser resolves again at navigation time (and may use a different
 * resolver, e.g. behind a proxy), so a failed pre-check must not kill a
 * render the browser could complete; the browser surfaces real failures.
 * NOTE: this is a pre-check, not a guarantee — the browser resolves again
 * at navigation time (same exposure as any fetcher); the check blocks the
 * trivial SSRF cases.
 */
async function dnsPrecheck(hostname) {
  try {
    const addrs = await Promise.race([
      lookup(hostname, { all: true }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("dns timeout")), 3000)),
    ]);
    if (!addrs.length) return { ok: true, skipped: "dns-empty" };
    const allPrivate = addrs.every((a) => isPrivateIpLiteral(a.address));
    if (allPrivate) return { ok: false, reason: `host "${hostname}" resolves to a private address` };
    return { ok: true };
  } catch {
    return { ok: true, skipped: "dns-unavailable" };
  }
}

const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 BenjiWorks-Render/1.0";

/** Launch headless Chromium. opts.proxy / opts.ignoreCertErrors are
 * local-test only — production never sets them (direct egress, real certs).
 * viewport overrides the default viewport (screenshot uses the caller's). */
export async function launchBrowser(opts = {}, viewport) {
  return puppeteer.launch({
    args: [...chromium.args, "--disable-dev-shm-usage",
      ...(opts.proxy ? [`--proxy-server=${opts.proxy}`] : []),
      ...(opts.ignoreCertErrors ? ["--ignore-certificate-errors"] : [])],
    defaultViewport: viewport || chromium.defaultViewport,
    executablePath: await chromium.executablePath(),
    headless: chromium.headless,
  });
}

/**
 * Render ONE page with an already-live browser: validate, DNS pre-check,
 * navigate, extract text + markdown. Closes its own page. Never throws —
 * every failure is a verdict. pageTimeoutMs bounds the navigation settle
 * wait (default RENDER_TIMEOUT_MS).
 * Returns { verdict, title, url_final, text, markdown, render_ms, ... }.
 * verdict "ok" | "unreachable" (navigation/DNS failure — the attempt was
 * made) | "invalid_url" (rejected before fetching).
 */
async function renderOne(browser, rawUrl, maxChars, opts, pageTimeoutMs) {
  const started = Date.now();
  const checked = validateUrl(rawUrl);
  if (!checked.ok) return { verdict: "invalid_url", reason: checked.reason, url: typeof rawUrl === "string" ? rawUrl : "", url_final: "", title: "", text: "", markdown: "", render_ms: Date.now() - started };
  const url = checked.url;
  const host = checked.hostname;

  if (isIP(host) === 0) {
    const dns = await dnsPrecheck(host);
    if (!dns.ok) {
      return { verdict: "unreachable", reason: dns.reason, url, url_final: url, title: "", text: "", markdown: "", render_ms: Date.now() - started };
    }
  }

  const cap = Math.max(1, Math.min(MAX_CHARS_CAP, Math.floor(maxChars) || MAX_CHARS_DEFAULT));
  let page = null;
  try {
    page = await browser.newPage();
    await page.setDefaultTimeout(pageTimeoutMs);
    await page.setUserAgent(USER_AGENT);
    let navError = null;
    try {
      await page.goto(url, { waitUntil: "networkidle2", timeout: pageTimeoutMs });
    } catch (e) {
      navError = e;
    }
    if (navError && navError.name !== "TimeoutError") {
      // Navigation itself failed (DNS, connection, proxy, cert...). The
      // frame's execution context is destroyed after a failed navigation,
      // so evaluating now would throw a misleading "Execution context was
      // destroyed" error instead of the real reason. A TimeoutError is
      // different: the page loaded but never reached network idle (long
      // polling, SSE) — the DOM is there and extraction below is valid.
      return {
        verdict: "unreachable",
        reason: `navigation failed: ${navError.message}`,
        url, url_final: url, title: "", text: "", markdown: "",
        render_ms: Date.now() - started,
      };
    }
    const data = await page.evaluate((max) => {
      const title = document.title || "";
      const bodyText = document.body ? document.body.innerText || "" : "";
      const text = bodyText.slice(0, max);
      // Lightweight markdown: block elements in document order, links as
      // [text](href). Nested blocks are skipped (the outer block owns them).
      const blocks = [...(document.body ? document.body.querySelectorAll("h1,h2,h3,p,li,pre,blockquote") : [])];
      const picked = new Set();
      const lines = [];
      const blockToMd = (el) => {
        const clone = el.cloneNode(true);
        clone.querySelectorAll("a").forEach((a) => {
          const href = a.getAttribute("href") || "";
          const t = (a.innerText || "").trim();
          a.replaceWith(document.createTextNode(href ? `[${t}](${href})` : t));
        });
        return (clone.innerText || "").trim();
      };
      for (const el of blocks) {
        let p = el.parentElement, nested = false;
        while (p) { if (picked.has(p)) { nested = true; break; } p = p.parentElement; }
        if (nested) continue;
        picked.add(el);
        const t = blockToMd(el);
        if (!t) continue;
        const tag = el.tagName;
        if (tag === "H1") lines.push("# " + t);
        else if (tag === "H2") lines.push("## " + t);
        else if (tag === "H3") lines.push("### " + t);
        else if (tag === "LI") lines.push("- " + t);
        else if (tag === "PRE") lines.push("```\n" + t + "\n```");
        else if (tag === "BLOCKQUOTE") lines.push("> " + t);
        else lines.push(t);
      }
      return { title, text, markdown: lines.join("\n\n").slice(0, max) };
    }, cap);
    const urlFinal = page.url();
    const renderMs = Date.now() - started;
    if (!data.text && !data.title && urlFinal === "about:blank") {
      return {
        verdict: "unreachable",
        reason: navError ? `navigation failed: ${navError.message}` : "page loaded no content",
        url, url_final: urlFinal, title: "", text: "", markdown: "", render_ms: renderMs,
      };
    }
    if (navError && !data.text && !data.title) {
      return {
        verdict: "unreachable",
        reason: `navigation failed: ${navError.message}`,
        url, url_final: urlFinal, title: "", text: "", markdown: "", render_ms: renderMs,
      };
    }
    return {
      verdict: "ok", url, url_final: urlFinal,
      title: data.title, text: data.text, markdown: data.markdown,
      render_ms: renderMs,
      note: navError ? "page kept connections open past the settle wait; extracted the loaded DOM" : undefined,
    };
  } catch (e) {
    return {
      verdict: "unreachable",
      reason: `render failed: ${e?.message || String(e)}`,
      url, url_final: url, title: "", text: "", markdown: "",
      render_ms: Date.now() - started,
    };
  } finally {
    if (page) { try { await page.close(); } catch { /* already closed */ } }
  }
}

/**
 * Render a URL in headless Chromium and extract rendered text + markdown.
 * Returns { verdict, title, url_final, text, markdown, render_ms, ... }.
 * verdict "ok" | "unreachable" (navigation/DNS failure — the attempt was made).
 * opts.proxy (local-test only): a --proxy-server value; production has
 * direct egress and never sets it.
 * opts.ignoreCertErrors (local-test only): the VM's egress proxy MITMs
 * TLS with its own CA. NEVER set in production — Vercel has direct
 * egress and real certificates; ignoring cert errors there would be a
 * security hole.
 */
export async function renderPage(rawUrl, maxChars = MAX_CHARS_DEFAULT, opts = {}) {
  let browser = null;
  try {
    browser = await launchBrowser(opts);
    return await renderOne(browser, rawUrl, maxChars, opts, RENDER_TIMEOUT_MS);
  } catch (e) {
    return {
      verdict: "unreachable",
      reason: `render failed: ${e?.message || String(e)}`,
      url: typeof rawUrl === "string" ? rawUrl : "", url_final: typeof rawUrl === "string" ? rawUrl : "",
      title: "", text: "", markdown: "", render_ms: 0,
    };
  } finally {
    if (browser) { try { await browser.close(); } catch { /* already closed */ } }
  }
}

/**
 * Batch render: render several URLs with ONE browser launch (the chromium
 * load is the expensive part — sharing it keeps a 5-page batch inside the
 * 60s function cap). Pages run sequentially in input order.
 * opts.deadlineMs (absolute epoch ms): the hard stop for the whole call —
 * the server sets it ~10s inside the function cap. Before each page, if
 * less than BATCH_DEADLINE_RESERVE_MS remains, that page and every page
 * after it get verdict "timeout" — the call returns what completed and
 * never hangs. Per-page navigation is also capped at the remaining budget.
 * Returns an array of per-URL results in input order, each in the same
 * shape as renderOne (plus verdict "timeout" for unstarted pages).
 */
export async function renderBatch(urls, maxChars = MAX_CHARS_DEFAULT, opts = {}) {
  const deadlineMs = opts.deadlineMs || Date.now() + 50000;
  const timeoutVerdict = (rawUrl) => ({
    verdict: "timeout",
    reason: "batch time budget exhausted before this page started",
    url: typeof rawUrl === "string" ? rawUrl : "", url_final: "",
    title: "", text: "", markdown: "", render_ms: 0,
  });
  if (deadlineMs - Date.now() < BATCH_DEADLINE_RESERVE_MS) {
    return urls.map(timeoutVerdict);
  }
  let browser = null;
  const results = [];
  try {
    browser = await launchBrowser(opts);
    for (const rawUrl of urls) {
      const remaining = deadlineMs - Date.now();
      if (remaining < BATCH_DEADLINE_RESERVE_MS) {
        results.push(timeoutVerdict(rawUrl));
        continue;
      }
      // Leave 1s of the remaining budget for closing/serializing.
      const pageTimeoutMs = Math.min(RENDER_TIMEOUT_MS, Math.max(5000, remaining - 1000));
      results.push(await renderOne(browser, rawUrl, maxChars, opts, pageTimeoutMs));
    }
  } catch (e) {
    // Browser launch (or an unexpected mid-batch failure): fill every
    // unstarted page as unreachable with the real reason.
    while (results.length < urls.length) {
      const rawUrl = urls[results.length];
      results.push({
        verdict: "unreachable",
        reason: `render failed: ${e?.message || String(e)}`,
        url: typeof rawUrl === "string" ? rawUrl : "", url_final: typeof rawUrl === "string" ? rawUrl : "",
        title: "", text: "", markdown: "", render_ms: 0,
      });
    }
  } finally {
    if (browser) { try { await browser.close(); } catch { /* already closed */ } }
  }
  return results;
}

/** Exact pixel dimensions from a PNG buffer's IHDR chunk. */
function pngDimensions(buf) {
  if (!buf || buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/**
 * Screenshot a URL in headless Chromium. dims: { width (320-1920),
 * height (240-1080), fullPage (bool) }. Returns { verdict: "ok", url,
 * url_final, width, height, png_bytes, png (Buffer), scale, full_page,
 * render_ms } or { verdict: "unreachable"|"invalid_url", reason, ... }.
 * The PNG is NEVER returned above SCREENSHOT_MAX_BYTES: the shot is
 * retaken at deviceScaleFactor 0.5, then 0.25, and as a last resort as a
 * viewport-only shot at 0.25 — still a real PNG of the page, never an
 * oversized response. Full-page captures are clipped at
 * SCREENSHOT_MAX_FULL_HEIGHT so one pathological page cannot blow the cap.
 * opts.proxy / opts.ignoreCertErrors are local-test only (see renderPage).
 */
export async function screenshotPage(rawUrl, dims = {}, opts = {}) {
  const started = Date.now();
  const width = dims.width || 1280;
  const height = dims.height || 800;
  const fullPage = dims.fullPage === true;
  const checked = validateUrl(rawUrl);
  if (!checked.ok) return { verdict: "invalid_url", reason: checked.reason, url: typeof rawUrl === "string" ? rawUrl : "", url_final: "", render_ms: Date.now() - started };
  const url = checked.url;
  const host = checked.hostname;

  if (isIP(host) === 0) {
    const dns = await dnsPrecheck(host);
    if (!dns.ok) {
      return { verdict: "unreachable", reason: dns.reason, url, url_final: url, render_ms: Date.now() - started };
    }
  }

  let browser = null;
  try {
    browser = await launchBrowser(opts, { width, height });
    const page = await browser.newPage();
    await page.setDefaultTimeout(RENDER_TIMEOUT_MS);
    await page.setUserAgent(USER_AGENT);
    let navError = null;
    try {
      await page.goto(url, { waitUntil: "networkidle2", timeout: RENDER_TIMEOUT_MS });
    } catch (e) {
      navError = e;
    }
    if (navError && navError.name !== "TimeoutError") {
      return {
        verdict: "unreachable",
        reason: `navigation failed: ${navError.message}`,
        url, url_final: url, render_ms: Date.now() - started,
      };
    }
    const urlFinal = page.url();
    if (!urlFinal || urlFinal === "about:blank") {
      return {
        verdict: "unreachable",
        reason: navError ? `navigation failed: ${navError.message}` : "page loaded no content",
        url, url_final: urlFinal || url, render_ms: Date.now() - started,
      };
    }
    let clip;
    if (fullPage) {
      const docHeight = await page.evaluate(() => Math.max(
        document.body ? document.body.scrollHeight : 0,
        document.documentElement ? document.documentElement.scrollHeight : 0,
      ));
      if (docHeight > SCREENSHOT_MAX_FULL_HEIGHT) {
        clip = { x: 0, y: 0, width, height: SCREENSHOT_MAX_FULL_HEIGHT };
      }
    }
    let png = null;
    let scale = 1;
    let usedFullPage = fullPage;
    for (const s of [1, 0.5, 0.25]) {
      scale = s;
      png = await page.screenshot({
        type: "png", fullPage: usedFullPage,
        ...(clip ? { clip } : {}),
        deviceScaleFactor: s, captureBeyondViewport: usedFullPage,
      });
      if (png.length <= SCREENSHOT_MAX_BYTES) break;
    }
    if (png.length > SCREENSHOT_MAX_BYTES) {
      // Last resort: viewport-only shot at quarter scale — still a real
      // PNG of the page top, never an oversized response.
      usedFullPage = false;
      clip = undefined;
      scale = 0.25;
      png = await page.screenshot({ type: "png", fullPage: false, deviceScaleFactor: 0.25, captureBeyondViewport: false });
    }
    const dimsOut = pngDimensions(png) || { width: Math.round(width * scale), height: Math.round(height * scale) };
    return {
      verdict: "ok", url, url_final: urlFinal,
      width: dimsOut.width, height: dimsOut.height,
      png_bytes: png.length, png, render_ms: Date.now() - started,
      scale, full_page: usedFullPage,
    };
  } catch (e) {
    return {
      verdict: "unreachable",
      reason: `screenshot failed: ${e?.message || String(e)}`,
      url, url_final: url, render_ms: Date.now() - started,
    };
  } finally {
    if (browser) { try { await browser.close(); } catch { /* already closed */ } }
  }
}

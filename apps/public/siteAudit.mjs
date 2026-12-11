// Website Audit Report — URL-health + domain-snapshot, light SEO meta fetch, SPF/DMARC. $0.50/call.
import { resolveTxt } from "node:dns/promises";
import { checkUrlHealth } from "./urlHealth.mjs";
import { checkDomainSnapshot, validateHostname } from "./domainSnapshot.mjs";

export const MAX_DOMAINS = 5;
export const MAX_DOMAIN_LEN = 253;
export const EXAMPLE_DOMAINS = ["example.com"];
const PATHS = ["", "/pricing", "/about", "/contact", "/blog"];

async function txt(name) {
  try {
    const r = await Promise.race([resolveTxt(name), new Promise((_, rej) => setTimeout(() => rej(0), 3000))]);
    return r.flat().join(" ");
  } catch { return null; }
}
async function fetchCapped(url, ms = 5000, cap = 65536) {
  try {
    const res = await fetch(url, { headers: { "User-Agent": "BenjiWorks-SiteAudit/1.0" }, signal: AbortSignal.timeout(ms) });
    let buf = "";
    for await (const c of res.body) { buf += new TextDecoder().decode(c); if (buf.length >= cap) break; }
    return { status: res.status, text: buf.slice(0, cap) };
  } catch { return { status: null, text: "" }; }
}
function meta(html, re) { const m = html.match(re); return m ? m[1].trim().slice(0, 200) : null; }
function strip(s) { return s.replace(/<[^>]*>/g, "").trim(); }

export function parseSeoHtml(html) {
  const seo = { title: null, description_present: false, canonical: null, h1_count: 0, h1_first: null, og: { title: false, description: false, image: false }, sitemap: false };
  seo.title = meta(html, /<title[^>]*>([^<]*)<\/title>/i);
  seo.description_present = /name=["']description["']/i.test(html);
  seo.canonical = meta(html, /<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i);
  const h1s = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => strip(m[1])).filter(Boolean);
  seo.h1_count = h1s.length;
  seo.h1_first = h1s[0] || null;
  for (const k of ["title", "description", "image"]) seo.og[k] = new RegExp(`<meta[^>]+property=["']og:${k}["'][^>]*content=["'][^"']+["']`, "i").test(html);
  return seo;
}
async function checkSeo(domain) {
  const { status, text: html } = await fetchCapped(`https://${domain}/`);
  if (status === null || !html) return parseSeoHtml("");
  const seo = parseSeoHtml(html);
  try {
    const sm = await fetch(`https://${domain}/sitemap.xml`, { method: "HEAD", signal: AbortSignal.timeout(5000) });
    seo.sitemap = sm.status >= 200 && sm.status < 300;
  } catch { /* absent */ }
  return seo;
}

export function scoreAndFindings(home, snap, seo, spf, dmarc, pages = []) {
  const tlsDays = snap.tls ? snap.tls.days_remaining : null;
  let score = 0;
  if (home.verdict === "ok") score += 25;
  if (snap.tls && snap.tls.present && tlsDays !== null && tlsDays > 30) score += 25;
  if (seo.title) score += 8;
  if (seo.description_present) score += 6;
  if (seo.h1_count > 0) score += 6;
  if (snap.a && snap.a.length) score += 8;
  if (snap.mx && snap.mx.length) score += 7;
  if (spf) score += 8;
  if (dmarc) score += 7;
  const findings = [];
  if (home.verdict !== "ok") findings.push(home.status ? `homepage returns ${home.status}` : "homepage unreachable");
  if (home.redirects > 0) findings.push(`homepage redirects ${home.redirects} time(s)`);
  for (const p of pages) if (p.status === 404) findings.push(`no ${p.path} page (404)`);
  if (!snap.tls || !snap.tls.present) findings.push("no TLS certificate");
  else if (tlsDays !== null && tlsDays <= 0) findings.push("TLS certificate expired");
  else if (tlsDays !== null && tlsDays <= 30) findings.push(`TLS expires in ${tlsDays} days`);
  for (const [c, f] of [
    [!seo.title, "missing page title"],
    [!seo.description_present, "no meta description"],
    [seo.h1_count === 0, "no H1 heading"],
    [!seo.sitemap, "no sitemap.xml"],
    [!snap.robots_txt, "no robots.txt"],
    [!snap.a || !snap.a.length, "no A record"],
    [!snap.mx || !snap.mx.length, "no MX record"],
    [!spf, "no SPF record"],
    [!dmarc, "no DMARC record"],
  ]) if (c) findings.push(f);
  return { score, findings };
}

async function checkOneDomain(raw) {
  const v = validateHostname(raw);
  if (!v.valid) return { domain: raw, error: v.reason, score: 0, findings: [`invalid domain: ${v.reason}`] };
  const domain = v.domain;
  const [uh, ds, seo, spfTxt, dmarcTxt] = await Promise.all([
    checkUrlHealth(PATHS.map((p) => `https://${domain}${p}`)),
    checkDomainSnapshot([domain]),
    checkSeo(domain),
    txt(domain),
    txt(`_dmarc.${domain}`),
  ]);
  const snap = ds.results[0];
  const home = uh.results[0];
  const pageList = uh.results.slice(1).map((r, i) => ({ path: PATHS[i + 1], status: r.status }));
  const spf = spfTxt ? /v=spf1/i.test(spfTxt) : false;
  const dmarc = dmarcTxt ? /v=DMARC1/i.test(dmarcTxt) : false;
  const { score, findings } = scoreAndFindings(home, snap, seo, spf, dmarc, pageList);
  return {
    domain,
    url_health: { homepage: { status: home.status, verdict: home.verdict, redirects: home.redirects, ms: home.ms }, pages: pageList },
    domain_snapshot: { a_count: snap.a ? snap.a.length : 0, mx_count: snap.mx ? snap.mx.length : 0, tls_present: !!(snap.tls && snap.tls.present), tls_days_remaining: snap.tls ? snap.tls.days_remaining : null, robots_txt: snap.robots_txt },
    seo,
    email_auth: { spf_present: spf, dmarc_present: dmarc },
    score,
    findings,
  };
}

export async function checkSiteAudit(domains) {
  const list = Array.isArray(domains) ? domains : [];
  const results = await Promise.all(list.map((d) => checkOneDomain(String(d ?? ""))));
  const counts = {
    total: results.length,
    valid: results.filter((r) => !r.error).length,
    invalid: results.filter((r) => r.error).length,
  };
  return { results, counts };
}

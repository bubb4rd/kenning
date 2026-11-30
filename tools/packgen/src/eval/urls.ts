import type { Item } from "@kenning/core";
import type { EvalCache } from "./cache.ts";
import type { EvalFinding } from "./types.ts";

export interface UrlCheckRecord {
  url: string;
  ok: boolean;
  status: number | null;
  finalUrl?: string;
  soft404?: boolean;
  error?: string;
  /** Stripped plain-text excerpt of the primary standard page for Tier 2 entailment checks. */
  excerpt?: string;
}

const SOFT_404_TITLE_RE = /\b(404|page\s+not\s+found|file\s+not\s+found|document\s+not\s+found|not\s+found)\b/i;

function extractPlainExcerpt(html: string): { title: string; excerpt: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = (titleMatch?.[1] ?? "").replace(/\s+/g, " ").trim();
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
  return { title, excerpt: body.slice(0, 3000) };
}

export async function verifySingleUrl(
  url: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 12_000,
): Promise<UrlCheckRecord> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "user-agent": "kenning-eval/0.1 (+https://github.com/bubb4rd/kenning)",
        accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
      },
    });
    const status = res.status;
    if (status < 200 || status >= 300) {
      return {
        url,
        ok: false,
        status,
        finalUrl: res.url || url,
        error: `HTTP ${status}`,
      };
    }

    const contentType = res.headers.get("content-type") ?? "";
    let excerpt = "";
    let soft404 = false;
    if (contentType.includes("text/") || contentType.includes("html") || contentType.includes("xml") || contentType === "") {
      const text = await res.text();
      const parsed = extractPlainExcerpt(text);
      excerpt = parsed.title ? `${parsed.title} — ${parsed.excerpt}` : parsed.excerpt;
      if (SOFT_404_TITLE_RE.test(parsed.title)) {
        soft404 = true;
      }
    }

    if (soft404) {
      return {
        url,
        ok: false,
        status,
        finalUrl: res.url || url,
        soft404: true,
        error: "soft-404 (page title indicates Not Found)",
      };
    }

    return {
      url,
      ok: true,
      status,
      finalUrl: res.url || url,
      excerpt: excerpt.slice(0, 3000),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      url,
      ok: false,
      status: null,
      error: msg,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface UrlCheckSummary {
  findings: EvalFinding[];
  recordsByUrl: Map<string, UrlCheckRecord>;
  cacheHits: number;
  cacheMisses: number;
}

/** Verify all unique sourceRef.url links across evaluated items with concurrency & caching. */
export async function checkItemSourceUrls(
  items: Item[],
  cache: EvalCache,
  opts: { fetchImpl?: typeof fetch; concurrency?: number; timeoutMs?: number } = {},
): Promise<UrlCheckSummary> {
  const urlsToItems = new Map<string, string[]>();
  for (const item of items) {
    const url = item.provenance.sourceRef?.url;
    if (!url) continue;
    const list = urlsToItems.get(url) ?? [];
    list.push(item.id);
    urlsToItems.set(url, list);
  }

  const recordsByUrl = new Map<string, UrlCheckRecord>();
  const uniqueUrls = [...urlsToItems.keys()];
  let cacheHits = 0;
  let cacheMisses = 0;

  const concurrency = Math.max(1, opts.concurrency ?? 6);
  let cursor = 0;
  const worker = async () => {
    while (cursor < uniqueUrls.length) {
      const url = uniqueUrls[cursor++]!;
      const cached = await cache.getUrlResult<UrlCheckRecord>(url);
      if (cached) {
        cacheHits++;
        recordsByUrl.set(url, cached);
        continue;
      }
      cacheMisses++;
      const rec = await verifySingleUrl(url, opts.fetchImpl ?? fetch, opts.timeoutMs);
      recordsByUrl.set(url, rec);
      // Cache all HTTP responses (including 404s) for speed; skip caching transient network aborts
      if (rec.status !== null) {
        await cache.setUrlResult(url, rec);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, uniqueUrls.length) }, () => worker()));

  const findings: EvalFinding[] = [];
  for (const [url, itemIds] of urlsToItems) {
    const rec = recordsByUrl.get(url);
    if (!rec || rec.ok) continue;
    const isBrokenHttp = rec.status === 404 || rec.status === 410 || rec.soft404 === true;
    const ruleId = isBrokenHttp ? "source/url-broken" : "source/url-unreachable";
    const severity = isBrokenHttp ? "error" : "warning";
    const reason = rec.error ?? `HTTP ${rec.status ?? "error"}`;
    for (const itemId of itemIds) {
      findings.push({
        ruleId,
        severity,
        tier: "tier2",
        itemId,
        message: `sourceRef.url "${url}" failed verification: ${reason}`,
      });
    }
  }

  return { findings, recordsByUrl, cacheHits, cacheMisses };
}

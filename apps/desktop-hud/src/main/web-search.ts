import { awaitWithSignal } from './live-transport.js';
import { readBoundedBody } from './bounded-http.js';
import { isGoogleNewsArticle, readSearchArticle, type ArticleReader } from './web-evidence.js';

/**
 * Live web search for the voice assistant.
 *
 * Grounding with Google Search is a billed Live/GenerateContent feature, so it
 * is rejected outright on free-tier API keys. That left the model with no way
 * to answer current-affairs questions except by driving Chrome to Google News,
 * which is slow and takes over the user's screen. This module performs the
 * lookup inside the HUD instead, using public RSS endpoints that need no API
 * key, and returns headlines, snippets, publishers and URLs for the model to
 * read out and cite.
 */

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
  source?: string;
  publishedAt?: string;
  previewImageUrl?: string;
  evidence?: 'headline' | 'snippet' | 'article';
}

export interface WebSearchResponse {
  query: string;
  news: boolean;
  hits: WebSearchHit[];
  providers: string[];
  fetchedAt: string;
  evidenceStatus?: 'none' | 'headline_only' | 'snippet' | 'article';
  /** Present when every provider failed, so the model can say so honestly. */
  error?: string;
}

const CACHE_TTL_MS = 3 * 60 * 1000;
const CACHE_MAX_ENTRIES = 128;
const inFlight = new Map<string, Promise<WebSearchResponse>>();
const REQUEST_TIMEOUT_MS = 8_000;
const MAX_SNIPPET = 320;
const cache = new Map<string, { at: number; value: WebSearchResponse }>();

const NEWS_HINT =
  /news|headline|current affair|breaking|today|latest|now|update|election|score|price|weather|stock|match|happening|cyclone|storm|flood|earthquake|summit|protest|verdict|resign|appointed|launch|announce/i;
const GENERIC_NEWS =
  /^(?:hey\s+|ok\s+)?(?:what(?:'s|s| is| are)?\s+)?(?:the\s+)?(?:today'?s?\s+)?(?:top\s+|latest\s+|current\s+)?(?:current\s+affairs?|news|headlines?|briefing|updates?)\b/i;
const RECENT_HINT =
  /\b(today|yesterday|latest|breaking|this week|right now|current affairs|cyclone|storm|flood|earthquake|weather|score|price)\b/i;
const STOP_WORDS = new Set(
  'a an the of to in on for from by with and or is are was were be been has have had do does did can could would should what why when where who how which tell me please you about explain give show find search won win awarded receive received coverage question information'.split(
    ' ',
  ),
);

function terms(text: string): string[] {
  return [
    ...new Set(
      (
        text
          .normalize('NFKD')
          .toLowerCase()
          .match(/[\p{L}\p{N}]+/gu) ?? []
      ).filter((word) => word.length >= 3 && !STOP_WORDS.has(word)),
    ),
  ];
}

function relevance(query: string, hit: WebSearchHit, allowWeak = false): number {
  const needles = terms(query);
  const haystack = new Set(terms(hit.title + ' ' + hit.snippet));
  if (!needles.length) return 0;
  let matches = 0;
  for (const word of needles) {
    if (
      haystack.has(word) ||
      (word.length >= 5 &&
        [...haystack].some(
          (other) =>
            other.length >= 5 &&
            Math.abs(other.length - word.length) <= 1 &&
            other.slice(0, -1) === word.slice(0, -1),
        ))
    )
      matches++;
  }
  const minimum = Math.min(needles.length, Math.max(2, Math.ceil(needles.length * 0.35)));
  return (allowWeak ? matches > 0 : matches >= minimum) ? matches / needles.length : 0;
}

const WORLD_HINT = /\b(world|global|international|foreign)\b/i;
const INDIA_FEED = 'hl=en-IN&gl=IN&ceid=IN:en';
const TOP_STORIES_URL = `https://news.google.com/rss?${INDIA_FEED}`;
const WORLD_URL = `https://news.google.com/rss/headlines/section/topic/WORLD?${INDIA_FEED}`;

function decodeEntities(input: string): string {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    '#39': "'",
  };
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-z]+|#39);/gi, (match, name) => named[String(name).toLowerCase()] ?? match);
}

/**
 * Google News descriptions are CDATA-wrapped HTML that is entity-escaped, so
 * decoding has to happen before tag stripping (and possibly in several passes).
 */
function cleanText(input: string, maxLength = Number.POSITIVE_INFINITY): string {
  let text = unwrapCdata(input);
  for (let pass = 0; pass < 3; pass++) {
    const next = decodeEntities(text).replace(/<[^>]*>/g, ' ');
    if (next === text) break;
    text = next;
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function unwrapCdata(value: string): string {
  const cdata = value.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return cdata ? cdata[1]! : value;
}

function readTag(block: string, tag: string): string | undefined {
  const match = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i'));
  if (!match) return undefined;
  const raw = unwrapCdata(match[1] ?? '').trim();
  return raw || undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Parse either RSS `<item>` or Atom `<entry>` records into search hits. */
function parseFeeds(xml: string, provider: string, limit: number): WebSearchHit[] {
  const hits: WebSearchHit[] = [];
  const blocks = [
    ...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi),
    ...xml.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi),
  ];
  for (const block of blocks) {
    const body = block[1] ?? '';
    const rawTitle = readTag(body, 'title');
    let url = readTag(body, 'link');
    if (!url) {
      const href = body.match(/<link[^>]*href="([^"]+)"/i);
      url = href ? decodeEntities(href[1]!) : undefined;
    }
    if (!rawTitle || !url) continue;

    const rawSource = readTag(body, 'source');
    const source = rawSource ? cleanText(rawSource, 80) : provider;
    // Google News appends " - Publisher" to the headline; the source field
    // already carries it.
    let title = cleanText(rawTitle, 240);
    if (rawSource)
      title = title.replace(new RegExp(`\\s+-\\s+${escapeRegExp(source)}$`), '').trim();

    hits.push({
      title,
      url: decodeEntities(url),
      snippet: cleanText(
        readTag(body, 'description') ?? readTag(body, 'summary') ?? '',
        MAX_SNIPPET,
      ),
      source,
      publishedAt:
        readTag(body, 'pubDate') ?? readTag(body, 'published') ?? readTag(body, 'updated'),
    });
    if (hits.length >= limit * 2) break;
  }
  return hits;
}

const MAX_FEED_BODY_BYTES = 1024 * 1024; // 1 MB cap

async function fetchText(url: string, parent?: AbortSignal): Promise<string | null> {
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      !['news.google.com', 'www.bing.com'].includes(parsed.hostname) ||
      parent?.aborted
    )
      return null;
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
    const res = await awaitWithSignal(
      fetch(url, {
        signal,
        redirect: 'error',
        headers: {
          'user-agent': 'GematronHUD/1.0',
          accept: 'application/rss+xml, application/xml, text/xml, */*',
        },
      }),
      signal,
    );
    if (!res.ok) return null;
    return new TextDecoder().decode(await readBoundedBody(res, signal, MAX_FEED_BODY_BYTES));
  } catch {
    return null;
  }
}

function dedupe(hits: WebSearchHit[], limit: number): WebSearchHit[] {
  const seen = new Set<string>();
  const out: WebSearchHit[] = [];
  for (const hit of hits) {
    const fingerprint = hit.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    if (!fingerprint || seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    out.push(hit);
    if (out.length >= limit) break;
  }
  return out;
}

/** Search public endpoints; never substitute unrelated top headlines for a topic. */
export async function webSearch(
  rawQuery: string,
  options: {
    limit?: number;
    news?: boolean;
    articleReader?: ArticleReader;
    signal?: AbortSignal;
  } = {},
): Promise<WebSearchResponse> {
  const query = rawQuery.trim().replace(/\s+/g, ' ').slice(0, 300);
  const limit = Math.min(Math.max(Math.floor(Number(options.limit) || 8), 1), 12);
  const news = options.news ?? NEWS_HINT.test(query);
  const fetchedAt = new Date().toISOString();
  if (options.signal?.aborted)
    return { query, news, hits: [], providers: [], fetchedAt, error: 'Search cancelled.' };
  if (!query) {
    return {
      query,
      news,
      hits: [],
      providers: [],
      fetchedAt,
      error: 'A search query is required.',
    };
  }
  const key = (news ? 'news' : 'web') + ':' + limit + ':' + query.toLowerCase();
  if (options.articleReader || options.signal)
    return searchProviders(query, news, limit, fetchedAt, options.articleReader, options.signal);
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;
  const pending = inFlight.get(key);
  if (pending) return pending;
  const task = searchProviders(query, news, limit, fetchedAt);
  inFlight.set(key, task);
  try {
    const value = await task;
    if (value.hits.length && value.evidenceStatus !== 'headline_only') {
      if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value!);
      cache.set(key, { at: Date.now(), value });
    }
    return value;
  } finally {
    inFlight.delete(key);
  }
}

async function searchProviders(
  query: string,
  news: boolean,
  limit: number,
  fetchedAt: string,
  articleReader: ArticleReader = readSearchArticle,
  signal?: AbortSignal,
): Promise<WebSearchResponse> {
  const generic =
    GENERIC_NEWS.test(query) &&
    !/\b(?:about|on|regarding|related to)\b/i.test(query) &&
    terms(query).every((word) =>
      /^(today|latest|top|current|affairs?|news|headlines?|briefing|updates?|india|indian|world|global|international|foreign|hey|okay|recent|daily)$/.test(
        word,
      ),
    );
  const recent = RECENT_HINT.test(query) && !/\b(?:19|20)\d{2}\b/.test(query);
  const newsUrl = (q: string, fresh = false) =>
    'https://news.google.com/rss/search?q=' +
    encodeURIComponent(q + (fresh ? ' when:7d' : '')) +
    '&' +
    INDIA_FEED;
  const bingUrl =
    'https://www.bing.com/search?q=' + encodeURIComponent(query) + '&format=rss&count=' + limit;
  type Provider = [string, string];
  const google: Provider = ['Google News', newsUrl(query, recent)];
  const bing: Provider = ['Bing', bingUrl];
  const plan: Provider[] = generic
    ? [['Google News top stories', WORLD_HINT.test(query) ? WORLD_URL : TOP_STORIES_URL]]
    : news
      ? [google, bing]
      : [bing, google];

  const collected: Array<{ hit: WebSearchHit; score: number; provider: string }> = [];
  const weak: typeof collected = [];
  const run = async ([provider, url]: Provider): Promise<void> => {
    const xml = await fetchText(url, signal);
    if (!xml) return;
    for (const hit of parseFeeds(xml, provider, Math.max(limit, 12))) {
      // Only ordinary public web links may be cited.
      if (!/^https?:\/\//i.test(hit.url)) continue;
      const score = generic ? 1 : relevance(query, hit);
      if (score > 0) collected.push({ hit, score, provider });
      else if (!generic && isGoogleNewsArticle(hit.url)) {
        const partial = relevance(query, hit, true);
        if (partial > 0) weak.push({ hit, score: partial, provider });
      }
    }
  };
  await Promise.all(plan.map(run));

  // Topical lookup may relax a freshness constraint or remove conversational
  // filler, but never switch to unrelated general headlines.
  if (!signal?.aborted && !generic && collected.length < Math.min(limit, 3)) {
    const compact = terms(query).join(' ');
    const retry: Provider[] = [];
    if (recent) retry.push(['Google News archive', newsUrl(query)]);
    if (compact && compact.toLowerCase() !== query.toLowerCase()) {
      retry.push(['Google News keywords', newsUrl(compact)]);
    }
    const words = terms(query);
    // An interrupted dictation can insert a mistranscribed phrase between a
    // person's name and a repeated title. Keep the outer anchors on retry.
    if (words.length >= 6 && (/[?!]/.test(query) || /\b(?:why|how|tell me|what)\b/i.test(query))) {
      const anchored = [...words.slice(0, 2), ...words.slice(-3)].join(' ');
      if (anchored !== compact) retry.push(['Google News entity recovery', newsUrl(anchored)]);
    }
    await Promise.all(retry.map(run));
  }
  collected.sort((a, b) => b.score - a.score);
  const hits = dedupe(
    collected.map((entry) => entry.hit),
    limit,
  );
  const selected = new Set(hits.map((hit) => hit.url));
  const providers = new Set(
    collected.filter((entry) => selected.has(entry.hit.url)).map((entry) => entry.provider),
  );
  // RSS descriptions often repeat the headline verbatim. Keep that distinction
  // explicit, and enrich a bounded number of topical results in parallel.
  for (const hit of hits) {
    const titleWords = new Set(terms(hit.title + ' ' + (hit.source ?? '')));
    hit.evidence =
      terms(hit.snippet).filter((word) => !titleWords.has(word)).length >= 5
        ? 'snippet'
        : 'headline';
  }
  if (!signal?.aborted && !generic) {
    const candidates = hits
      .filter(
        (hit) =>
          isGoogleNewsArticle(hit.url) || (hit.source === 'Bing' && hit.evidence === 'headline'),
      )
      .slice(0, 3);
    // Google News indexes article bodies. A location or entity may be absent
    // from the headline. Read promising candidates before rejecting them;
    // never expose weak candidates unless their article passes relevance.
    const tentative = new Map<WebSearchHit, string>();
    const seen = new Set(hits.map((hit) => hit.url));
    for (const entry of weak.sort((a, b) => b.score - a.score)) {
      if (candidates.length >= 3) break;
      if (seen.has(entry.hit.url)) continue;
      seen.add(entry.hit.url);
      tentative.set(entry.hit, entry.provider);
      candidates.push(entry.hit);
    }
    await Promise.all(
      candidates.map(async (hit) => {
        try {
          const article = await articleReader(hit.url, query + ' ' + hit.title, signal);
          if (article?.text && /^https:\/\//i.test(article.url)) {
            const provider = tentative.get(hit);
            if (provider && relevance(query, { ...hit, snippet: article.text }) === 0) return;
            hit.url = article.url;
            hit.snippet = article.text;
            hit.evidence = 'article';
            if (article.previewImageUrl) hit.previewImageUrl = article.previewImageUrl;
            if (provider) {
              hits.push(hit);
              providers.add(provider);
            }
          }
        } catch {
          /* preserve the original feed and its evidence label */
        }
      }),
    );
    const rank = { article: 2, snippet: 1, headline: 0 };
    hits.sort(
      (a, b) =>
        rank[b.evidence ?? 'headline'] - rank[a.evidence ?? 'headline'] ||
        relevance(query, b) - relevance(query, a),
    );
    hits.splice(limit);
  }
  if (signal?.aborted)
    return { query, news, hits: [], providers: [], fetchedAt, error: 'Search cancelled.' };
  const evidenceStatus = hits.some((hit) => hit.evidence === 'article')
    ? 'article'
    : hits.some((hit) => hit.evidence === 'snippet')
      ? 'snippet'
      : hits.length
        ? 'headline_only'
        : 'none';
  return {
    query,
    news,
    hits,
    providers: [...providers],
    fetchedAt,
    evidenceStatus,
    ...(hits.length === 0
      ? {
          error:
            'No live results relevant to this query were returned by the search providers. Try a shorter named-entity or exact-title query; do not invent an answer.',
        }
      : {}),
  };
}

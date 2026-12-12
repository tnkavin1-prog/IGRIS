import { readPublicImage } from './web-evidence.js';
import { webSearch } from './web-search.js';
import { awaitWithSignal } from './live-transport.js';
import { readBoundedBody } from './bounded-http.js';

export interface WebImageHit {
  title: string;
  sourceUrl: string;
  dataUrl: string;
  source: string;
}
export interface WebImageResponse {
  query: string;
  images: WebImageHit[];
  error?: string;
}

export function imageQueryFromText(raw: string): string | null {
  const text = raw
    .trim()
    .replace(/^(?:hey\s+)?(?:gematron|igris)[,\s:]+/i, '')
    .replace(
      /^without\s+(?:downloading|saving)(?:\s+(?:the\s+)?(?:images?|photos?|pictures?|files?))?\s*[,;:]\s*/i,
      '',
    );
  const match = text.match(
    /^(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:show|display|find|search for|fetch|get|give|bring up)\s+(?:me\s+)?(?:some\s+|an?\s+|the\s+|\d+\s+|(?:one|two|three)\s+)?(?:(?:real|relevant|historical|web|online)\s+)*(?:images?|photos?|pictures?|photographs?)\s+(?:of|for|about)\s+(.+?)\s*[?.!]*$/i,
  );
  return (
    match?.[1]
      ?.trim()
      .replace(
        /\s+without\s+(?:saving|downloading)(?:\s+(?:them|the images|images))?(?:\s+(?:to|on)\s+(?:my|the)\s+(?:computer|pc|device|disk))?\s*$/i,
        '',
      )
      .replace(
        /^(?:the\s+)?(?:history|historical events?|topics?|subjects?)\s+(?:such as|like|for example)\s+(?:the\s+)?/i,
        '',
      )
      .slice(0, 220) || null
  );
}

function canonicalWord(word: string): string {
  // Match lexical historical aliases, not one hard-coded event. Dates remain exact.
  if (/^(?:revolt|rebellion|mutiny|uprising|insurrection)s?$/.test(word)) return 'rebellion';
  return word;
}
function words(text: string): string[] {
  return [
    ...new Set(
      (text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])
        .filter(
          (w) =>
            ![
              'the',
              'of',
              'in',
              'on',
              'a',
              'an',
              'and',
              'for',
              'to',
              'file',
              'jpg',
              'jpeg',
              'png',
              'svg',
              'webp',
            ].includes(w),
        )
        .map(canonicalWord),
    ),
  ];
}
function relevant(query: string, title: string): boolean {
  const rawTerms = words(query),
    hay = new Set(words(title));
  const core = rawTerms.filter(
    (w) =>
      ![
        'site',
        'archaeological',
        'historical',
        'history',
        'photos',
        'pictures',
        'images',
        'photographs',
      ].includes(w),
  );
  const terms = core.length ? core : rawTerms;
  if (terms.some((w) => /^\d{3,4}$/.test(w) && !hay.has(w))) return false;
  const count = terms.filter(
    (w) =>
      hay.has(w) ||
      (w.length >= 5 &&
        [...hay].some(
          (t) =>
            t.length >= 5 && (t === w + 's' || w === t + 's' || t.slice(0, -1) === w.slice(0, -1)),
        )),
  ).length;
  return (
    terms.length > 0 && count >= Math.min(terms.length, Math.max(2, Math.ceil(terms.length * 0.65)))
  );
}

interface WikiPage {
  pageid?: number;
  title?: string;
  index?: number;
  thumbnail?: { source?: string };
  imageinfo?: Array<{ thumburl?: string; descriptionurl?: string; mime?: string }>;
}
interface Candidate {
  title: string;
  sourceUrl: string;
  source: string;
  url: string;
}
type Download = (url: string) => Promise<string | null>;
async function wikiCandidates(
  query: string,
  commons: boolean,
  parent: AbortSignal,
): Promise<Candidate[]> {
  const host = commons ? 'commons.wikimedia.org' : 'en.wikipedia.org';
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: query,
    gsrnamespace: commons ? '6' : '0',
    gsrlimit: '6',
    prop: commons ? 'imageinfo' : 'pageimages',
    format: 'json',
  });
  if (commons) {
    params.set('iiprop', 'url|mime');
    params.set('iiurlwidth', '480');
  } else {
    params.set('pithumbsize', '480');
    params.set('pilicense', 'free');
  }
  try {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(6500)]);
    signal.throwIfAborted();
    const r = await awaitWithSignal(
      fetch('https://' + host + '/w/api.php?' + params.toString(), {
        redirect: 'error',
        signal,
        headers: {
          'user-agent': 'GematronHUD/1.0 (public educational image lookup)',
          accept: 'application/json',
        },
      }),
      signal,
    );
    if (!r.ok) return [];
    const parsed = JSON.parse((await readBoundedBody(r, signal, 512 * 1024)).toString('utf8')) as {
      query?: { pages?: Record<string, WikiPage> };
    };
    const out: Candidate[] = [];
    for (const page of Object.values(parsed.query?.pages ?? {}).sort(
      (a, b) => (a.index ?? 99) - (b.index ?? 99),
    )) {
      const title = page.title ?? '';
      if (!relevant(query, title) || !Number.isSafeInteger(page.pageid) || page.pageid! <= 0)
        continue;
      const info = page.imageinfo?.[0];
      if (commons && !/^image\/(?:png|jpeg|svg\+xml)$/.test(info?.mime ?? '')) continue;
      const url = commons ? info?.thumburl : page.thumbnail?.source;
      if (!url) continue;
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch {
        continue;
      }
      if (
        parsedUrl.protocol !== 'https:' ||
        !['upload.wikimedia.org', 'thumb.wikimedia.org'].includes(parsedUrl.hostname) ||
        parsedUrl.username ||
        parsedUrl.password ||
        parsedUrl.port
      )
        continue;
      // Only a Wikimedia-generated raster preview of an SVG is allowed.
      if (commons && info?.mime === 'image/svg+xml' && !/\.png$/i.test(parsedUrl.pathname))
        continue;
      for (const key of [...parsedUrl.searchParams.keys()])
        if (key.startsWith('utm_')) parsedUrl.searchParams.delete(key);
      out.push({
        title: title.replace(/^File:/, '').replace(/\.(?:jpeg|jpg|png|svg)$/i, ''),
        sourceUrl: 'https://' + host + '/?curid=' + page.pageid,
        source: commons ? 'Wikimedia Commons' : 'Wikipedia',
        url: parsedUrl.href,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** Public image-search index. Each invocation negotiates its own query token,
 * checks the echoed query and takes only search-provider preview URLs. No
 * cookies, account, API key, browser cache, or challenge bypass. */
async function broadCandidates(query: string, parent: AbortSignal): Promise<Candidate[]> {
  const headers = {
    'user-agent': 'GematronHUD/1.0 (public educational image lookup)',
    accept: '*/*',
  };
  const signal = AbortSignal.any([parent, AbortSignal.timeout(7000)]);
  async function boundedText(url: string, referer?: string): Promise<string> {
    signal.throwIfAborted();
    const r = await awaitWithSignal(
      fetch(url, {
        redirect: 'error',
        signal,
        headers: { ...headers, ...(referer ? { referer } : {}) },
      }),
      signal,
    );
    if (!r.ok) return '';
    return (await readBoundedBody(r, signal, 2 * 1024 * 1024)).toString('utf8');
  }
  try {
    const landing =
      'https://duckduckgo.com/?' + new URLSearchParams({ q: query, iax: 'images', ia: 'images' });
    const html = await boundedText(landing);
    const token = html.match(/\bvqd=["']?([\d-]{6,100})/)?.[1];
    if (!token) return [];
    const endpoint =
      'https://duckduckgo.com/i.js?' +
      new URLSearchParams({ q: query, vqd: token, o: 'json', l: 'us-en', f: ',,,,,', p: '1' });
    const data = JSON.parse(await boundedText(endpoint, landing)) as {
      query?: string;
      results?: Array<{ title?: string; url?: string; thumbnail?: string; image?: string }>;
    };
    if (
      data.query?.trim().toLowerCase() !== query.trim().toLowerCase() ||
      !Array.isArray(data.results)
    )
      return [];
    const out: Candidate[] = [];
    for (const item of data.results.slice(0, 45)) {
      if (
        typeof item.title !== 'string' ||
        typeof item.url !== 'string' ||
        typeof item.thumbnail !== 'string' ||
        !relevant(query, item.title)
      )
        continue;
      try {
        const source = new URL(item.url),
          thumb = new URL(item.thumbnail);
        if (
          !['http:', 'https:'].includes(source.protocol) ||
          source.username ||
          source.password ||
          thumb.protocol !== 'https:' ||
          !/^tse\d+\.mm\.bing\.net$/i.test(thumb.hostname) ||
          thumb.username ||
          thumb.password ||
          thumb.port
        )
          continue;
        out.push({
          title: item.title.slice(0, 180),
          sourceUrl: source.href,
          source: source.hostname.replace(/^www\./, ''),
          url: thumb.href,
        });
      } catch {
        /* malformed result */
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Image retrieval is explicit, read-only, keyless and bounded. The renderer sees
 * raster data URLs, never arbitrary external image URLs or active SVG content. */
export async function webImageSearch(
  raw: string,
  options: { limit?: number; download?: Download; signal?: AbortSignal } = {},
): Promise<WebImageResponse> {
  const query = raw.trim().replace(/\s+/g, ' ').slice(0, 220);
  const limit = Math.min(3, Math.max(1, Math.floor(options.limit ?? 1) || 1));
  if (!query) return { query, images: [], error: 'An image subject is required.' };
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(30000)])
    : AbortSignal.timeout(30000);
  const cancelled = () => ({ query, images: [], error: 'Image lookup cancelled or timed out.' });
  if (signal.aborted) return cancelled();
  const download = options.download ?? ((url: string) => readPublicImage(url, signal));
  const images: WebImageHit[] = [];
  const seen = new Set<string>();
  const take = async (candidates: Candidate[]) => {
    const unique = new Map(candidates.map((candidate) => [candidate.url, candidate]));
    const pending = [...unique.values()]
      .filter((candidate) => !seen.has(candidate.url))
      .slice(0, Math.max(0, 6 - seen.size));
    for (let offset = 0; offset < pending.length && images.length < limit && !signal.aborted;) {
      const batch = pending.slice(offset, offset + Math.max(1, limit - images.length));
      offset += batch.length;
      for (const candidate of batch) seen.add(candidate.url);
      const results = await Promise.all(
        batch.map(async (candidate) => {
          try {
            signal.throwIfAborted();
            const dataUrl = await awaitWithSignal(download(candidate.url), signal);
            return dataUrl &&
              /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(dataUrl) &&
              dataUrl.length < 1024 * 1024
              ? {
                  title: candidate.title,
                  sourceUrl: candidate.sourceUrl,
                  source: candidate.source,
                  dataUrl,
                }
              : null;
          } catch {
            return null;
          }
        }),
      );
      for (const image of results) if (image && images.length < limit) images.push(image);
    }
  };
  const [wiki, commons, broad] = await Promise.all([
    wikiCandidates(query, false, signal),
    wikiCandidates(query, true, signal),
    broadCandidates(query, signal),
  ]);
  if (signal.aborted) return cancelled();
  const subjectWords = new Set(words(query));
  const score = (candidate: Candidate) => {
    const titleWords = words(candidate.title);
    return (
      titleWords.filter((w) => subjectWords.has(w)).length * 10 -
      titleWords.filter((w) => !subjectWords.has(w)).length * 2
    );
  };
  // Do not substitute a related institution for an exact subject image.
  const candidates = [...wiki, ...commons, ...broad].sort((a, b) => score(b) - score(a));
  const exact = candidates.filter((c) => words(c.title).join(' ') === words(query).join(' '));
  const historicalEvent =
    words(query).includes('rebellion') && words(query).some((w) => /^\d{3,4}$/.test(w));
  await take(exact.length && !historicalEvent ? exact : candidates);
  if (!signal.aborted && images.length < limit && broad.length) await take(broad);
  if (!signal.aborted && images.length < limit && seen.size < 6) {
    const search = await webSearch(query, { limit: 6, signal });
    await take(
      search.hits
        .filter(
          (h) =>
            h.evidence === 'article' &&
            h.previewImageUrl &&
            relevant(query, h.title) &&
            !/(?:logo|placeholder|default-image|favicon|site-icon)/i.test(h.previewImageUrl),
        )
        .map((h) => ({
          title: h.title + ' (publisher image)',
          sourceUrl: h.url,
          source: h.source ?? 'Publisher',
          url: h.previewImageUrl!,
        })),
    );
  }
  if (signal.aborted) return cancelled();
  return {
    query,
    images,
    ...(!images.length
      ? {
          error:
            'No relevant public raster image could be retrieved. The sources may lack a usable image or block access.',
        }
      : {}),
  };
}

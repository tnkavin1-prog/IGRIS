import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { awaitWithSignal } from './live-transport.js';
import { readBoundedBody } from './bounded-http.js';

const MAX_BYTES = 2 * 1024 * 1024;
const NEWS_HOST = 'news.google.com';
export type ArticleReader = (
  url: string,
  query: string,
  signal?: AbortSignal,
) => Promise<{ url: string; text: string; previewImageUrl?: string } | null>;

export function isGoogleNewsArticle(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      url.protocol === 'https:' &&
      url.hostname === NEWS_HOST &&
      /^\/(?:rss\/)?articles\/[A-Za-z0-9_-]{25,}$/.test(url.pathname) &&
      !url.username &&
      !url.password &&
      !url.port
    );
  } catch {
    return false;
  }
}

function publicHttps(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      isIP(url.hostname.replace(/^\[|\]$/g, '')) ||
      !url.hostname.includes('.') ||
      /(?:^|\.)(?:localhost|local|internal|test|invalid|onion)$/.test(url.hostname)
    )
      return null;
    return url;
  } catch {
    return null;
  }
}

export function isPublicIPv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const [a = 0, b = 0, c = 0] = address.split('.').map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b! >= 64 && b! <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b! >= 16 && b! <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

/** Only Google's fixed public navigation endpoints are fetched here. */
async function googleText(
  url: string,
  signal: AbortSignal,
  init: RequestInit = {},
  redirects = 0,
): Promise<string | null> {
  if (redirects > 3) return null;
  signal.throwIfAborted();
  const response = await awaitWithSignal(
    fetch(url, { ...init, signal, redirect: 'manual' }),
    signal,
  );
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get('location');
    void response.body?.cancel().catch(() => undefined);
    if (!location || init.method === 'POST') return null;
    const next = new URL(location, url);
    if (next.origin !== 'https://news.google.com' || !isGoogleNewsArticle(next.href)) return null;
    return googleText(next.href, signal, init, redirects + 1);
  }
  if (!response.ok || !response.body) return null;
  return (await readBoundedBody(response, signal, MAX_BYTES)).toString('utf8');
}

/** Resolve the public Google News publisher navigation link. Undocumented
 * endpoint: treat any changed protocol, blocking response or missing URL as
 * unavailable, never as evidence. No cookies, credentials or challenge bypass. */
async function resolveNews(raw: string, signal: AbortSignal): Promise<string | null> {
  if (!isGoogleNewsArticle(raw)) return raw;
  const news = new URL(raw);
  const id = news.pathname.split('/').pop()!;
  const html = await googleText('https://news.google.com/rss/articles/' + id + '?oc=5', signal);
  const timestamp = Number(html?.match(/data-n-a-ts="(\d+)"/)?.[1]);
  const signature = html?.match(/data-n-a-sg="([A-Za-z0-9_-]+)"/)?.[1];
  if (!signature || !Number.isSafeInteger(timestamp) || timestamp <= 0) return null;
  const args = [
    'garturlreq',
    [
      [
        'en-US',
        'US',
        ['FINANCE_TOP_INDICES', 'WEB_TEST_1_0_0'],
        null,
        null,
        1,
        1,
        'US:en',
        null,
        180,
        null,
        null,
        null,
        null,
        null,
        0,
        null,
        null,
        [1608992183, 723341000],
      ],
      'en-US',
      'US',
      1,
      [2, 3, 4, 8],
      1,
      0,
      '655000234',
      0,
      0,
      null,
      0,
    ],
    id,
    timestamp,
    signature,
  ];
  const body = new URLSearchParams({
    'f.req': JSON.stringify([[['Fbv4je', JSON.stringify(args), null, 'generic']]]),
  });
  const response = await googleText(
    'https://news.google.com/_/DotsSplashUi/data/batchexecute?rpcids=Fbv4je',
    signal,
    {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
        referer: 'https://news.google.com/',
      },
    },
  );
  for (const line of (response ?? '').split(/\r?\n/)) {
    if (!line.startsWith('[[')) continue;
    try {
      for (const row of JSON.parse(line) as unknown[][]) {
        if (row[0] !== 'wrb.fr' || row[1] !== 'Fbv4je' || typeof row[2] !== 'string') continue;
        const result = JSON.parse(row[2]) as unknown[];
        if (result[0] === 'garturlres' && typeof result[1] === 'string' && publicHttps(result[1]))
          return result[1];
      }
    } catch {
      /* protocol changed */
    }
  }
  return null;
}

/** Fetch public HTTPS only, pin the DNS result to prevent DNS rebinding,
 * revalidate every redirect, enforce TLS for the original hostname. */
async function readPublicBytes(
  raw: string,
  signal: AbortSignal,
  mode: 'html' | 'image',
  redirects = 0,
): Promise<{ url: string; body: Buffer; mime: string } | null> {
  const maxBytes = mode === 'image' ? 700 * 1024 : MAX_BYTES;
  const url = publicHttps(raw);
  if (!url || signal.aborted || redirects > 2) return null;
  const addresses = await awaitWithSignal(lookup(url.hostname, { family: 4, all: true }), signal);
  if (signal.aborted || !addresses.length || addresses.some((a) => !isPublicIPv4(a.address)))
    return null;
  const response = await new Promise<{ location?: string; body?: Buffer; mime?: string } | null>(
    (resolve) => {
      const req = request(
        {
          protocol: 'https:',
          hostname: addresses[0]!.address,
          port: 443,
          servername: url.hostname,
          path: url.pathname + url.search,
          method: 'GET',
          signal,
          headers: {
            host: url.host,
            'user-agent': 'GematronHUD/1.0 (public article reader)',
            accept: mode === 'image' ? 'image/jpeg,image/png' : 'text/html,application/xhtml+xml',
            'accept-encoding': 'identity',
          },
        },
        (res) => {
          if ([301, 302, 303, 307, 308].includes(res.statusCode ?? 0)) {
            res.destroy();
            resolve({ location: res.headers.location });
            return;
          }
          const mime = String(res.headers['content-type'] ?? '')
            .split(';')[0]!
            .trim()
            .toLowerCase();
          const accepted =
            mode === 'image'
              ? /^(image\/jpeg|image\/png)$/.test(mime)
              : /^(text\/html|application\/xhtml\+xml)$/.test(mime);
          if (
            res.statusCode !== 200 ||
            !accepted ||
            Number(res.headers['content-length'] || 0) > maxBytes
          ) {
            res.destroy();
            resolve(null);
            return;
          }
          const chunks: Buffer[] = [];
          let bytes = 0;
          res.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > maxBytes) {
              res.destroy();
              resolve(null);
            } else chunks.push(chunk);
          });
          res.on('end', () => resolve({ body: Buffer.concat(chunks), mime }));
          res.on('error', () => resolve(null));
          res.on('aborted', () => resolve(null));
        },
      );
      req.on('error', () => resolve(null));
      req.end();
    },
  );
  if (response?.location)
    return readPublicBytes(new URL(response.location, url).href, signal, mode, redirects + 1);
  return response?.body && response.mime
    ? { url: url.href, body: response.body, mime: response.mime }
    : null;
}

/** Only small JPEG/PNG files with plausible dimensions are accepted; no SVG or active content. */
export function rasterDataUrl(body: Buffer, mime: string): string | null {
  if (body.length > 700 * 1024 || body.length < 24) return null;
  let w = 0,
    h = 0;
  if (
    mime === 'image/png' &&
    body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    body.toString('ascii', 12, 16) === 'IHDR'
  ) {
    w = body.readUInt32BE(16);
    h = body.readUInt32BE(20);
  } else if (mime === 'image/jpeg' && body[0] === 255 && body[1] === 216) {
    for (let i = 2; i + 8 < body.length;) {
      if (body[i] !== 255) break;
      while (body[i] === 255) i++;
      const marker = body[i++]!;
      if (marker === 0xd9 || marker === 0xda || i + 2 > body.length) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const len = body.readUInt16BE(i);
      if (len < 2 || i + len > body.length) break;
      if (
        [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(
          marker,
        ) &&
        len >= 7
      ) {
        h = body.readUInt16BE(i + 3);
        w = body.readUInt16BE(i + 5);
        break;
      }
      i += len;
    }
  }
  if (!w || !h || w > 4096 || h > 4096 || w * h > 12_000_000) return null;
  return 'data:' + mime + ';base64,' + body.toString('base64');
}

export async function readPublicImage(raw: string, parent?: AbortSignal): Promise<string | null> {
  try {
    const timeout = AbortSignal.timeout(9000);
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
    const result = await readPublicBytes(raw, signal, 'image');
    return result ? rasterDataUrl(result.body, result.mime) : null;
  } catch {
    return null;
  }
}

function previewImage(html: string, base: string): string | undefined {
  // Use only the publisher's explicit Open Graph image, never arbitrary page images.
  for (const meta of html.matchAll(/<meta\b[^>]{0,2000}>/gi)) {
    if (!/\b(?:property|name)\s*=\s*["']og:image(?::secure_url)?["']/i.test(meta[0])) continue;
    const value = meta[0].match(/\bcontent\s*=\s*(["'])(.*?)\1/i)?.[2];
    if (!value) continue;
    try {
      const url = new URL(value.replace(/&amp;/g, '&'), base);
      if (publicHttps(url.href)) return url.href;
    } catch {
      /* invalid metadata */
    }
  }
  return undefined;
}

function plain(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(
      /&(?:amp|quot|apos|nbsp|lt|gt|#39);/gi,
      (m) =>
        ({
          '&amp;': '&',
          '&quot;': '"',
          '&apos;': "'",
          '&nbsp;': ' ',
          '&lt;': '<',
          '&gt;': '>',
          '&#39;': "'",
        })[m.toLowerCase()] ?? ' ',
    )
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, value: string) => {
      const n = value[0]?.toLowerCase() === 'x' ? parseInt(value.slice(1), 16) : Number(value);
      return n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extract a small verbatim evidence window from visible article paragraphs,
 * not navigation, scripts, arbitrary page metadata or model instructions. */
export function extractArticleEvidence(html: string, query: string): string {
  const stop = new Set(
    'can tell why did what who how the and was were for from with that this have about won receive received awarded please'.split(
      ' ',
    ),
  );
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter(
    (w) => !stop.has(w),
  );
  const cleaned = html.replace(
    /<(script|style|nav|footer|header|aside|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi,
    ' ',
  );
  const candidates = [...cleaned.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((m, i) => ({
      i,
      text: plain(m[1] ?? ''),
    }))
    .filter(
      (p) =>
        p.text.length >= 75 &&
        !/^(subscribe|sign up|cookie|advertisement|read more|copyright)\b/i.test(p.text),
    );
  const ranked = candidates
    .map((p) => {
      const lower = p.text.toLowerCase();
      const matches = words.filter(
        (w) => lower.includes(w) || (w.length >= 6 && lower.includes(w.slice(0, -1))),
      ).length;
      return {
        ...p,
        matches,
        score:
          matches * 4 +
          (/\b(for her|for his|in recognition|contribution|research|because|recognized|recognised|awarded for)\b/i.test(
            p.text,
          )
            ? 2
            : 0),
      };
    })
    .filter((p) => p.matches >= Math.min(2, words.length) && p.matches > 0)
    .sort((a, b) => b.score - a.score);
  const out: string[] = [];
  for (const p of ranked.slice(0, 4)) {
    if (!out.includes(p.text)) out.push(p.text);
  }
  return out.join('\n').slice(0, 1400);
}

export const readSearchArticle: ArticleReader = async (raw, query, parent) => {
  const timeout = AbortSignal.timeout(14_000);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  try {
    const target = await resolveNews(raw, signal);
    if (!target) return null;
    const page = await readPublicBytes(target, signal, 'html');
    if (!page) return null;
    const html = page.body.toString('utf8');
    const text = extractArticleEvidence(html, query);
    return text ? { url: page.url, text, previewImageUrl: previewImage(html, page.url) } : null;
  } catch {
    return null;
  }
};

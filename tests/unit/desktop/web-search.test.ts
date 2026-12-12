import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webSearch } from '../../../apps/desktop-hud/src/main/web-search.js';

const GOOGLE_NEWS_XML = `<?xml version="1.0"?><rss version="2.0"><channel>
<item>
  <title>Quad announces maritime pact - The Hindu</title>
  <link>https://news.google.com/rss/articles/abc123</link>
  <pubDate>Mon, 17 Nov 2026 08:00:00 GMT</pubDate>
  <source url="https://www.thehindu.com">The Hindu</source>
  <description><![CDATA[<a href="https://news.google.com/rss/articles/abc123">Quad announces maritime pact</a>&nbsp;&nbsp;<font color="#6f6f6f">The Hindu</font>]]></description>
</item>
<item>
  <title>Cyclone Akvan alert for coastal states - NDTV</title>
  <link>https://news.google.com/rss/articles/def456</link>
  <pubDate>Mon, 17 Nov 2026 03:36:00 GMT</pubDate>
  <source url="https://www.ndtv.com">NDTV</source>
  <description><![CDATA[Andhra Pradesh &amp; Odisha on alert.]]></description>
</item>
</channel></rss>`;

const BING_XML = `<?xml version="1.0"?><rss version="2.0"><channel>
<item>
  <title>Bitcoin price today</title>
  <link>https://example.com/btc</link>
  <description>The live Bitcoin price is $64,958.15 &amp; rising.</description>
  <pubDate>Mon, 17 Nov 2026 12:48:00 GMT</pubDate>
</item>
</channel></rss>`;

function mockFetch(map: Record<string, string>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    const match = Object.entries(map).find(([fragment]) => url.includes(fragment));
    if (!match) return Promise.resolve(new Response('', { status: 404 }));
    return Promise.resolve(new Response(match[1], { status: 200 }));
  });
}

describe('webSearch', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses the top-stories feed for a bare current-affairs question', async () => {
    const fetchSpy = mockFetch({ 'news.google.com/rss?': GOOGLE_NEWS_XML });
    const result = await webSearch('what are the top news headlines today');

    expect(result.hits.length).toBeGreaterThan(0);
    expect(fetchSpy.mock.calls[0]?.[0]?.toString()).toContain('news.google.com/rss?');
    expect(result.providers[0]).toBe('Google News top stories');
    // The publisher is already in its own field, so the suffix is dropped.
    expect(result.hits[0]?.title).toBe('Quad announces maritime pact');
    expect(result.hits[0]?.source).toBe('The Hindu');
    expect(result.hits[0]?.publishedAt).toContain('17 Nov 2026');
  });

  it('strips escaped HTML out of snippets and decodes entities', async () => {
    mockFetch({ 'news.google.com/rss': GOOGLE_NEWS_XML });
    const result = await webSearch('quad maritime pact coverage');
    const snippet = result.hits[0]?.snippet ?? '';

    expect(snippet).not.toContain('<a');
    expect(snippet).not.toContain('&nbsp;');
    expect(snippet).toContain('Quad announces maritime pact');
    expect(result.hits.some((hit) => hit.title.includes('Cyclone'))).toBe(false);
  });

  it('searches the topic before the feed for a topical news query', async () => {
    const fetchSpy = mockFetch({ 'news.google.com/rss': GOOGLE_NEWS_XML });
    await webSearch('cyclone akvan odisha landfall');
    const firstUrl = fetchSpy.mock.calls[0]?.[0]?.toString() ?? '';

    expect(firstUrl).toContain('/rss/search');
    expect(firstUrl).toContain('when%3A7d');
  });

  it('falls back to the general web index for a non-news question', async () => {
    const fetchSpy = mockFetch({ 'bing.com/search': BING_XML });
    const result = await webSearch('radius of the earth in km');

    expect(fetchSpy.mock.calls[0]?.[0]?.toString()).toContain('bing.com/search');
    expect(result.news).toBe(false);
    expect(result.hits).toEqual([]);
    expect(result.error).toBeDefined();
  });

  it('reports an honest error instead of inventing results when every provider fails', async () => {
    mockFetch({});
    const result = await webSearch('nothing will answer this query');

    expect(result.hits).toEqual([]);
    expect(result.error).toMatch(/no live results/i);
    expect(result.providers).toEqual([]);
  });

  it('does not dispatch a cancelled private-session search', async () => {
    const controller = new AbortController();
    controller.abort();
    const spy = mockFetch({});
    const result = await webSearch('cancelled private session query', {
      signal: controller.signal,
    });
    expect(result.hits).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses redirects and oversized streaming feeds before parsing', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(GOOGLE_NEWS_XML + ' '.repeat(1024 * 1024));
    });
    const result = await webSearch('today top headlines india', {
      signal: new AbortController().signal,
    });
    expect(spy).toHaveBeenCalled();
    expect(spy.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true);
    expect(result.hits).toEqual([]);
  });

  it('rejects an empty query without any network calls', async () => {
    const fetchSpy = mockFetch({});
    const result = await webSearch('   ');

    expect(result.error).toMatch(/query is required/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('deduplicates identical headlines across providers', async () => {
    mockFetch({ 'news.google.com': GOOGLE_NEWS_XML, 'bing.com': GOOGLE_NEWS_XML });
    const result = await webSearch('quad maritime pact');
    const titles = result.hits.map((hit) => hit.title);

    expect(new Set(titles).size).toBe(titles.length);
  });
});

describe('historical and relevance regressions', () => {
  const medal =
    '<rss><channel><item><title>Vikram Sarabhai Medal awarded to Astrophysicist Annapurni Subramaniam</title><link>https://example.org/medal</link><description>Recognized for contributions to space research in developing countries.</description></item></channel></rss>';
  it('finds historical facts despite a misspelled name and never forces a seven-day window', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      return Promise.resolve(
        new Response(
          url.includes('news.google.com/rss/search') && !url.includes('when%3A7d')
            ? medal
            : BING_XML,
        ),
      );
    });
    const result = await webSearch('Annapurna Subramaniam COSPAR Vikram Sarabhai medal');
    expect(result.hits.map((h) => h.title)).toEqual([
      'Vikram Sarabhai Medal awarded to Astrophysicist Annapurni Subramaniam',
    ]);
    expect(spy.mock.calls.some(([url]) => String(url).includes('when%3A7d'))).toBe(false);
  });

  it('does not replace a missing topical result with unrelated top stories', async () => {
    const spy = mockFetch({ 'news.google.com/rss?': GOOGLE_NEWS_XML });
    const result = await webSearch('historical award for obscure scientist');
    expect(result.hits).toEqual([]);
    expect(spy.mock.calls.some(([url]) => String(url).includes('news.google.com/rss?'))).toBe(
      false,
    );
  });
  it('does not cache a failed lookup as a successful result', async () => {
    const spy = mockFetch({});
    await webSearch('recoverable historical medal lookup');
    const before = spy.mock.calls.length;
    await webSearch('recoverable historical medal lookup');
    expect(spy.mock.calls.length).toBeGreaterThan(before);
  });
});

it('coalesces overlapping identical lookups', async () => {
  const spy = mockFetch({ 'news.google.com/rss/search': GOOGLE_NEWS_XML });
  const [first, second] = await Promise.all([
    webSearch('quad maritime pact', { limit: 2 }),
    webSearch('quad maritime pact', { limit: 2 }),
  ]);
  expect(first.hits.length).toBeGreaterThan(0);
  expect(second).toEqual(first);
  expect(
    spy.mock.calls.filter(([url]) => String(url).includes('news.google.com/rss/search')),
  ).toHaveLength(1);
});

it('recovers named entities around an interrupted spoken phrase', async () => {
  const title = 'Vikram Sarabhai Medal awarded to Astrophysicist Annapurni Subramaniam';
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const q = new URL(String(input)).searchParams.get('q') || '';
    const body =
      q.toLowerCase() === 'annapurna subramaniam vikram sarabhai medal'
        ? '<rss><channel><item><title>' +
          title +
          '</title><link>https://example.org/award</link></item></channel></rss>'
        : '<rss><channel></channel></rss>';
    return Promise.resolve(new Response(body));
  });
  const result = await webSearch(
    'Can you tell me why did Annapurna Subramaniam won the Casper Vikramam? Vikram Sarabhai medal?',
  );
  expect(result.hits[0]?.title).toBe(title);
  expect(spy.mock.calls.length).toBeLessThanOrEqual(5);
});

it('reads a publisher article when the feed only repeats the headline', async () => {
  const title = 'Scientist Mira Rao receives Aurora Research Medal';
  mockFetch({
    'news.google.com/rss/search':
      '<rss><channel><item><title>' +
      title +
      '</title><link>https://news.google.com/rss/articles/CBMiABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890</link><description>' +
      title +
      '</description></item></channel></rss>',
  });
  const articleReader = vi.fn(async () => ({
    url: 'https://research.example.org/aurora-medal',
    text: 'Scientist Mira Rao received the Aurora Research Medal for pioneering low-cost ocean monitoring instruments for coastal communities.',
  }));
  const result = await webSearch('Why did Mira Rao receive the Aurora Research Medal?', {
    articleReader,
  });
  expect(articleReader).toHaveBeenCalledTimes(1);
  expect(result.hits[0]?.url).toBe('https://research.example.org/aurora-medal');
  expect(result.hits[0]?.snippet).toContain('low-cost ocean monitoring');
  expect(result.hits[0]?.evidence).toBe('article');
});

it('keeps a headline-only result honest when a publisher cannot be read', async () => {
  const title = 'Engineer Leena Das receives Horizon Innovation Award';
  mockFetch({
    'news.google.com/rss/search':
      '<rss><channel><item><title>' +
      title +
      '</title><link>https://news.google.com/rss/articles/CBMiABCDEFGHIJKLMNOPQRSTUVWXYZ9876543210</link><description>' +
      title +
      '</description></item></channel></rss>',
  });
  const articleReader = vi.fn(async () => null);
  const result = await webSearch('Why did Leena Das receive the Horizon Innovation Award?', {
    articleReader,
  });
  expect(result.hits[0]?.evidence).toBe('headline');
  expect(result.evidenceStatus).toBe('headline_only');
});

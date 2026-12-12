import { afterEach, describe, expect, it, vi } from 'vitest';
import { webSearch } from '../../../apps/desktop-hud/src/main/web-search.js';
import { isSelfDiagnosisRequest } from '../../../apps/desktop-hud/src/main/self-repair/diagnostic-entry.js';
import { classifyIncidentSymptom } from '../../../apps/desktop-hud/src/main/self-repair/incident-recorder.js';

afterEach(() => vi.restoreAllMocks());

describe('search recovery', () => {
  it('reads a promising headline before rejecting it when the requested location is only in the article', async () => {
    const url = 'https://news.google.com/rss/articles/CBMiABCDEF1234567890abcdefghijklmnop';
    const headline = 'Department approves two new space hubs in Gujarat and Tamil Nadu';
    const rss =
      '<rss><channel><item><title>' +
      headline +
      '</title><link>' +
      url +
      '</link><description>' +
      headline +
      '</description></item></channel></rss>';
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (input) =>
        new Response(String(input).includes('news.google.com/rss/search') ? rss : '<rss/>'),
    );
    const reader = vi.fn(async () => ({
      url: 'https://example.org/space-hubs',
      text: 'The space vehicle cluster in Thoothukudi will focus on launch vehicle manufacturing, testing and integration.',
    }));
    const result = await webSearch('Thoothukudi space vehicle cluster', { articleReader: reader });
    expect(result.hits[0]?.snippet).toContain('Thoothukudi');
    expect(result.hits[0]?.evidence).toBe('article');
    expect(result.hits[0]?.url).toBe('https://example.org/space-hubs');
  });

  it('does not return weak headlines without corroborating article evidence', async () => {
    const rss =
      '<rss><channel><item><title>New space station crew launches</title><link>https://news.google.com/rss/articles/CBMiABCDEF1234567890abcdefghijklmnoq</link></item></channel></rss>';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(rss));
    const result = await webSearch('Thoothukudi space vehicle cluster', {
      articleReader: async () => ({
        url: 'https://example.org/unrelated',
        text: 'The orbital station crew returned after a space mission.',
      }),
    });
    expect(result.hits).toEqual([]);
  });
});

describe('self diagnosis intent', () => {
  it('routes questions about Gematron search and image problems to diagnostics', () => {
    expect(
      isSelfDiagnosisRequest(
        'Can you tell me what are the problems facing you while web searching and displaying images in Gematron?',
      ),
    ).toBe(true);
    expect(classifyIncidentSymptom('Gematron web search failed')).toBe('web_search');
    expect(classifyIncidentSymptom('Gematron cannot display web images')).toBe('web_images');
    expect(isSelfDiagnosisRequest('What problems face the space industry?')).toBe(false);
  });
});

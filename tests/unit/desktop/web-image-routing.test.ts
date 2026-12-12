import { describe, it, expect, vi, afterEach } from 'vitest';
import { GeminiLiveService } from '../../../apps/desktop-hud/src/main/gemini-live.js';
import type { CDPClient } from '../../../apps/desktop-hud/src/main/cdp-client.js';
import {
  imageQueryFromText,
  webImageSearch,
} from '../../../apps/desktop-hud/src/main/web-images.js';
import { rasterDataUrl } from '../../../apps/desktop-hud/src/main/web-evidence.js';

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4R0AAAAASUVORK5CYII=';
const dataUrl = 'data:image/png;base64,' + PNG;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function fixtures() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    const pages = url.includes('commons.wikimedia.org')
      ? {
          2: {
            pageid: 2,
            title: 'File:Mira Rao.png',
            index: 1,
            imageinfo: [
              { thumburl: 'https://upload.wikimedia.org/portrait.png', mime: 'image/png' },
            ],
          },
        }
      : {
          1: {
            pageid: 1,
            title: 'Mira Rao Research Institute',
            index: 1,
            thumbnail: { source: 'https://upload.wikimedia.org/institute.png' },
          },
        };
    return new Response(JSON.stringify({ query: { pages } }), { status: 200 });
  });
}

describe('public images', () => {
  it('cancels a stalled image index without dispatching any fallback or download', async () => {
    const controller = new AbortController();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => new Promise<Response>(() => {}));
    const download = vi.fn(async () => dataUrl);
    const result = webImageSearch('Mira Rao', { signal: controller.signal, download });
    controller.abort();
    expect((await result).images).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(download).not.toHaveBeenCalled();
  }, 1000);
  it('parses explicit image requests and leaves ordinary questions alone', () => {
    expect(imageQueryFromText('Gematron, can you show me 2 images of Mira Rao?')).toBe('Mira Rao');
    expect(imageQueryFromText('What are your web image problems?')).toBeNull();
  });
  it('prefers the exact named subject over a related institution and returns a source', async () => {
    fixtures();
    const download = vi.fn(async () => dataUrl);
    const result = await webImageSearch('Mira Rao', { download });
    expect(result.images).toEqual([
      {
        title: 'Mira Rao',
        source: 'Wikimedia Commons',
        sourceUrl: 'https://commons.wikimedia.org/?curid=2',
        dataUrl,
      },
    ]);
    expect(download).toHaveBeenCalledWith('https://upload.wikimedia.org/portrait.png');
  });
  it('validates raster bytes and rejects active SVG and oversized dimensions', () => {
    expect(rasterDataUrl(Buffer.from(PNG, 'base64'), 'image/png')).toBe(dataUrl);
    expect(
      rasterDataUrl(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/png'),
    ).toBeNull();
    const bomb = Buffer.from(PNG, 'base64');
    bomb.writeUInt32BE(100000, 16);
    expect(rasterDataUrl(bomb, 'image/png')).toBeNull();
  });
});
describe('image tool dispatch', () => {
  it('advertises a real image search tool and dispatches its result without model credentials', async () => {
    const cdp = {
      isConnected: () => false,
      getActiveTab: async () => null,
    } as unknown as CDPClient;
    const svc = new GeminiLiveService(cdp);
    const state = svc as any;
    const messages: any[] = [];
    svc.on('conversation-message', (m) => messages.push(m));
    const send = vi.fn();
    state.socket = { readyState: 1, send };
    try {
      state.sendSetup();
      const declarations = JSON.parse(send.mock.calls[0]![0]).setup.tools.flatMap(
        (t: any) => t.functionDeclarations ?? [],
      );
      expect(declarations.some((d: any) => d.name === 'web_image_search')).toBe(true);
      const result = {
        query: 'Mira Rao',
        images: [
          {
            title: 'Mira Rao',
            source: 'Wikimedia Commons',
            sourceUrl: 'https://commons.wikimedia.org/?curid=2',
            dataUrl,
          },
        ],
      };
      // Stub only the external image lookup boundary; exercise actual typed and Live dispatch.
      const lookup = vi
        .spyOn(await import('../../../apps/desktop-hud/src/main/web-images.js'), 'webImageSearch')
        .mockResolvedValue(result);
      expect(svc.sendText('Show me an image of Mira Rao')).toBe(true);
      await vi.waitFor(() =>
        expect(messages.some((m) => m.imageGallery?.[0]?.dataUrl === dataUrl)).toBe(true),
      );
      await state.executeToolCalls(
        [{ id: 'img1', name: 'web_image_search', args: { query: 'Mira Rao' } }],
        state.executionGeneration,
        state.socket,
      );
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(messages.filter((m) => m.imageGallery?.[0]?.dataUrl === dataUrl)).toHaveLength(2);
      const replies = send.mock.calls.map(([p]) => JSON.parse(p)).filter((p) => p.toolResponse);
      expect(replies.at(-1).toolResponse.functionResponses[0].response.result.displayed).toBe(1);
      expect(JSON.stringify(replies)).not.toContain(PNG);
    } finally {
      state.socket = null;
      svc.dispose();
    }
  });
});

describe('historical image retrieval', () => {
  it('recognizes the original conversational request without treating no-save as a subject', () => {
    expect(
      imageQueryFromText(
        'Without downloading images, can you get me the images of the history such as the 1857 revolt?',
      ),
    ).toBe('1857 revolt');
  });
  it('recognizes historical aliases, accepts safe raster map previews and deduplicates the same thumbnail', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      const thumb =
        'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a1/Indian_Rebellion_of_1857.jpg/500px-Indian_Rebellion_of_1857.jpg';
      const pages = url.includes('commons.wikimedia.org')
        ? {
            2: {
              pageid: 2,
              title: 'File:Indian Rebellion of 1857.jpg',
              index: 1,
              imageinfo: [
                { thumburl: thumb + '?utm_source=commons.wikimedia.org', mime: 'image/jpeg' },
              ],
            },
            3: {
              pageid: 3,
              title: 'File:Sepoy Mutiny 1857.png',
              index: 2,
              imageinfo: [
                { thumburl: 'https://upload.wikimedia.org/mutiny.png', mime: 'image/png' },
              ],
            },
            4: {
              pageid: 4,
              title: 'File:Indian revolt of 1857 states map.svg',
              index: 3,
              imageinfo: [
                { thumburl: 'https://thumb.wikimedia.org/map.svg.png', mime: 'image/svg+xml' },
              ],
            },
            5: {
              pageid: 5,
              title: 'File:Another revolt 1919.jpg',
              index: 4,
              imageinfo: [
                { thumburl: 'https://upload.wikimedia.org/wrong.jpg', mime: 'image/jpeg' },
              ],
            },
          }
        : {
            1: {
              pageid: 1,
              title: 'Indian Rebellion of 1857',
              index: 1,
              thumbnail: { source: thumb + '?utm_source=en.wikipedia.org' },
            },
          };
      return new Response(JSON.stringify({ query: { pages } }), { status: 200 });
    });
    const download = vi.fn(async () => dataUrl);
    const result = await webImageSearch('1857 revolt', { limit: 3, download });
    expect(result.images).toHaveLength(3);
    expect(result.images.map((i) => i.title).join(' ')).toContain('Mutiny');
    expect(result.images.map((i) => i.title).join(' ')).toContain('map');
    expect(download).toHaveBeenCalledTimes(3);
    expect(download.mock.calls.flat().join(' ')).not.toContain('wrong.jpg');
  });
});

describe('general image search', () => {
  it('queries a broad image index afresh for each subject and rejects stale results', async () => {
    const queries: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const u = new URL(String(input));
      if (u.hostname !== 'duckduckgo.com') return new Response('', { status: 429 });
      if (u.pathname === '/') return new Response('vqd="4-123456789"');
      const q = u.searchParams.get('q') ?? '';
      queries.push(q);
      return new Response(
        JSON.stringify({
          query: q,
          results: [
            {
              title: 'Unrelated previous topic: 1857 Revolt',
              url: 'https://example.org/revolt',
              thumbnail: 'https://tse1.mm.bing.net/th/id/OIP.old',
            },
            {
              title: q,
              url: 'https://example.org/' + encodeURIComponent(q),
              thumbnail: 'https://tse1.mm.bing.net/th/id/OIP.' + encodeURIComponent(q),
            },
          ],
        }),
      );
    });
    const download = vi.fn(async () => dataUrl);
    const a = await webImageSearch('Rakhigarhi site', { limit: 1, download });
    const b = await webImageSearch('Chola bronze sculptures', { limit: 1, download });
    expect(a.images[0]?.title).toBe('Rakhigarhi site');
    expect(b.images[0]?.title).toBe('Chola bronze sculptures');
    expect(queries).toEqual(['Rakhigarhi site', 'Chola bronze sculptures']);
    expect(download.mock.calls.flat().join(' ')).not.toContain('OIP.old');
  });
});

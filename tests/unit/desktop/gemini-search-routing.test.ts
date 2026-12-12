import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiLiveService } from '../../../apps/desktop-hud/src/main/gemini-live.js';
import type { CDPClient } from '../../../apps/desktop-hud/src/main/cdp-client.js';
import { webSearch } from '../../../apps/desktop-hud/src/main/web-search.js';

vi.mock('../../../apps/desktop-hud/src/main/web-search.js', () => ({
  webSearch: vi.fn(async () => ({
    query: 'award',
    news: false,
    providers: ['Test provider'],
    fetchedAt: '2026-12-11T00:00:00Z',
    evidenceStatus: 'article',
    hits: [
      {
        title: 'Mira Rao receives Aurora Medal',
        url: 'https://research.example.org/medal',
        source: 'Research Institute',
        evidence: 'article',
        snippet: 'For pioneering ocean monitoring instruments.',
      },
    ],
  })),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Gemini text search grounding', () => {
  it('provides current factual award evidence to the selected text model in one generation call', async () => {
    const cdp = {
      isConnected: () => false,
      getActiveTab: async () => null,
    } as unknown as CDPClient;
    const service = new GeminiLiveService(cdp);
    const messages: Array<{ kind: string; text?: string; sources?: Array<{ url: string }> }> = [];
    service.on('conversation-message', (msg) => messages.push(msg));
    service.updateSettings({ apiKey: 'fixture-only-key', modelId: 'gemini-4-hydrogen' });
    const model = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(
          JSON.stringify({
            candidates: [
              { content: { parts: [{ text: 'For pioneering ocean monitoring instruments.' }] } },
            ],
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal('fetch', model);
    try {
      expect(service.sendText('Why did Mira Rao receive the Aurora Medal?')).toBe(true);
      await vi.waitFor(() => expect(messages.some((m) => m.kind === 'assistant')).toBe(true));
      expect(webSearch).toHaveBeenCalledTimes(1);
      expect(model).toHaveBeenCalledTimes(1);
      expect(String(model.mock.calls[0]?.[1].body)).toContain(
        'For pioneering ocean monitoring instruments.',
      );
      expect(messages.find((m) => m.kind === 'assistant')?.sources?.[0]?.url).toBe(
        'https://research.example.org/medal',
      );
    } finally {
      service.dispose();
    }
  });
});

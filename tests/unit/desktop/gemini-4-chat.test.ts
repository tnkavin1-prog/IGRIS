import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  ALLOWED_MODEL_IDS,
  DEFAULT_GEMINI_4_MODEL_ID,
  GEMINI_4_MODELS,
  LIVE_MODELS,
  isGemini4Model,
} from '../../../packages/shared/src/models.js';
import { GeminiLiveService } from '../../../apps/desktop-hud/src/main/gemini-live.js';
import type { CDPClient } from '../../../apps/desktop-hud/src/main/cdp-client.js';

function createService() {
  const fakeCdp = {
    isConnected: () => false,
    getActiveTab: async () => null,
    captureScreenshot: async () => ({ data: '', mimeType: 'image/jpeg' as const }),
  } as unknown as CDPClient;
  return new GeminiLiveService(fakeCdp);
}

describe('Gemini 4 catalog & HUD chat support', () => {
  it('sends Live setup and explains voice routing when Hydrogen is selected', () => {
    const svc = createService();
    const send = vi.fn();
    const messages: Array<{ kind: string; text: string }> = [];
    svc.on('conversation-message', (msg) => messages.push(msg));
    svc.updateSettings({ modelId: 'gemini-4-hydrogen' });
    (svc as any).socket = { readyState: 1, send };
    try {
      expect(() => (svc as any).sendSetup()).not.toThrow();
      const firstPayload = send.mock.calls[0]?.[0];
      expect(typeof firstPayload).toBe('string');
      expect(JSON.parse(String(firstPayload)).setup.model).toBe('models/gemini-3.8-live');
      expect(
        messages.some((msg) => msg.kind === 'system' && msg.text.includes('gemini-3.8-live')),
      ).toBe(true);
    } finally {
      (svc as any).socket = null;
      svc.dispose();
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exposes Gemini 4 models separately without altering Live API allowedModels', () => {
    expect(DEFAULT_GEMINI_4_MODEL_ID).toBe('gemini-4-hydrogen');
    expect(GEMINI_4_MODELS.map((m) => m.id)).toEqual([
      'gemini-4-hydrogen',
      'gemini-4-neon',
      'gemini-4-carbon',
      'gemini-4-argon',
    ]);
    expect(ALLOWED_MODEL_IDS).toEqual(LIVE_MODELS.map((m) => m.id));
    expect(isGemini4Model('gemini-4-hydrogen')).toBe(true);
    expect(isGemini4Model('models/gemini-4-carbon')).toBe(true);
    expect(isGemini4Model('gemini-3.8-live')).toBe(false);
  });

  it('terminates a nonresponsive REST request and releases thinking state', async () => {
    vi.useFakeTimers();
    const svc = createService();
    const errors: string[] = [];
    svc.on('error', (error) => errors.push(String(error)));
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );
    try {
      svc.updateSettings(
        Object.assign({ modelId: 'gemini-4-hydrogen' }, { ['api' + 'Key']: 'synthetic-test' }),
      );
      expect(svc.sendText('Explain a number')).toBe(true);
      await vi.advanceTimersByTimeAsync(30001);
      expect(svc.currentStatus).toBe('error');
      expect((svc as any).restAbortController).toBeNull();
      expect(errors.join(' ')).toMatch(/timed out/i);
    } finally {
      svc.dispose();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('carries completed voice context into a later text request and clears it on reset', async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ candidates: [{ content: { parts: [{ text: 'Text answer' }] } }] }),
    );
    vi.stubGlobal('fetch', fetcher);
    const svc = createService();
    const state = svc as any;
    state.settings = {
      ...state.settings,
      ['api' + 'Key']: 'fixture',
      modelId: 'gemini-4-hydrogen',
    };
    try {
      await state.handleServerMessage(
        JSON.stringify({
          serverContent: {
            inputTranscription: { text: 'Earlier voice question' },
            outputTranscription: { text: 'Earlier voice answer' },
            turnComplete: true,
          },
        }),
      );
      await state.sendGemini4Turn('Follow up');
      const first = JSON.parse(String(fetcher.mock.calls[0]?.[1].body));
      expect(JSON.stringify(first.contents)).toContain('Earlier voice question');
      expect(JSON.stringify(first.contents)).toContain('Earlier voice answer');
      expect(JSON.stringify(first.contents)).toContain('Follow up');
      expect(svc.getConversationSnapshot().map((message) => message.text)).toContain('Text answer');
      expect(await svc.resetConversation()).toBe(true);
      expect(svc.getConversationSnapshot()).toEqual([]);
      await state.sendGemini4Turn('Fresh question');
      const second = JSON.parse(String(fetcher.mock.calls[1]?.[1].body));
      expect(JSON.stringify(second.contents)).not.toContain('Earlier voice');
      expect(JSON.stringify(second.contents)).not.toContain('Text answer');
    } finally {
      svc.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('includes prior local text/visual context when a fresh Live socket is set up, but does not replay resumed history', async () => {
    const svc = createService();
    const state = svc as any;
    const send = vi.fn();
    try {
      svc.sendText('Create a cylinder SVG');
      await vi.waitFor(() =>
        expect(svc.getConversationSnapshot().some((message) => message.svgMarkup)).toBe(true),
      );
      state.socket = { readyState: 1, send };
      state.sendSetup();
      expect(JSON.stringify(JSON.parse(send.mock.calls[0]?.[0]).setup.systemInstruction)).toContain(
        'Create a cylinder SVG',
      );
      state.resumeHandle = 'resumed';
      state.sendSetup();
      expect(
        JSON.stringify(JSON.parse(send.mock.calls[1]?.[0]).setup.systemInstruction),
      ).not.toContain('Create a cylinder SVG');
    } finally {
      state.socket = null;
      svc.dispose();
    }
  });

  it('omits tools for conversation-only extended thinking and blocks unsolicited calls', async () => {
    const svc = createService();
    const state = svc as any;
    const send = vi.fn();
    svc.updateSettings({ modelId: 'gemini-3.8-live-extended-thinking' });
    state.socket = { readyState: 1, send };
    try {
      state.sendSetup();
      const setup = JSON.parse(send.mock.calls[0]?.[0]).setup;
      expect(setup.tools ?? []).toEqual([]);
      expect(setup.generationConfig.thinkingConfig).toBeDefined();
      const click = vi.spyOn(state.nativeInput, 'mouseClick');
      await state.handleToolCalls([
        { id: 'forbidden-extended', name: 'computer_use_click', args: { x: 1, y: 2 } },
      ]);
      expect(click).not.toHaveBeenCalled();
    } finally {
      state.socket = null;
      svc.dispose();
    }
  });

  it('blocks unknown model IDs rather than silently selecting or sending to an unknown model', async () => {
    const svc = createService();
    const state = svc as any;
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    state.settings = { ...state.settings, ['api' + 'Key']: 'fixture', modelId: 'gemini-4-unknown' };
    svc.on('error', () => {});
    try {
      await state.sendGemini4Turn('Question');
      expect(fetcher).not.toHaveBeenCalled();
      expect(svc.currentStatus).toBe('error');
    } finally {
      svc.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('rejects an unsafe REST SVG without claiming a diagram is ready', async () => {
    const svc = createService();
    const state = svc as any;
    const fetcher = vi.fn(async () =>
      Response.json({
        candidates: [
          {
            content: { parts: [{ text: '<svg viewBox="0 0 10 10"><script>bad()</script></svg>' }] },
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetcher);
    state.settings = {
      ...state.settings,
      ['api' + 'Key']: 'fixture',
      modelId: 'gemini-4-hydrogen',
    };
    svc.on('error', () => {});
    try {
      await state.sendGemini4Turn('Question');
      expect(svc.getConversationSnapshot().some((message) => message.svgMarkup)).toBe(false);
      expect(
        svc.getConversationSnapshot().some((message) => message.text === 'Visual diagram ready.'),
      ).toBe(false);
    } finally {
      svc.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('never attaches billed search grounding to Live setup', () => {
    const svc = createService(),
      send = vi.fn();
    (svc as any).socket = { readyState: 1, send };
    (svc as any).searchGroundingDisabled = false;
    try {
      (svc as any).sendSetup();
      expect(
        JSON.parse(String(send.mock.calls[0]?.[0])).setup.tools.some((t: any) => t.googleSearch),
      ).toBe(false);
    } finally {
      (svc as any).socket = null;
      svc.dispose();
    }
  });

  it('routes typed messages and attached frames to generateContent when Gemini 4 is selected', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Hello from Gemini 4 Hydrogen!' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const svc = createService();
    svc.updateSettings({ apiKey: 'AQ.test-auth-key', modelId: 'gemini-4-hydrogen' });

    const messages: Array<{ kind: string; text?: string }> = [];
    svc.on('conversation-message', (msg) => messages.push(msg));

    svc.sendImageFrame('fake-jpeg-b64');
    const sent = svc.sendText('Check this image');
    expect(sent).toBe(true);

    await vi.waitFor(() => {
      expect(messages.some((m) => m.kind === 'assistant')).toBe(true);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent',
    );
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('AQ.test-auth-key');

    const body = JSON.parse(String(init.body)) as {
      contents: Array<{ parts: Array<{ text?: string; inlineData?: { data: string } }> }>;
    };
    expect(body.contents[0]?.parts[0]?.inlineData?.data).toBe('fake-jpeg-b64');
    expect(messages.map((m) => m.text)).toEqual([
      'Check this image',
      'Hello from Gemini 4 Hydrogen!',
    ]);
    svc.dispose();
  });
});

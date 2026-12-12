import { describe, expect, it, vi } from 'vitest';
import {
  GeminiModelProvider,
  MODEL_ERROR_CODES,
} from '../../../apps/desktop-hud/src/main/model-provider.js';

const make = (fetchImpl: typeof fetch) =>
  new GeminiModelProvider({ apiKey: 'fixture', model: 'fixture-model', fetchImpl });

describe('Gemini provider boundary', () => {
  it('does not dispatch a request which is already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetcher = vi.fn(async () => Response.json({ candidates: [] }));
    await expect(
      make(fetcher).generate({ prompt: 'test', signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('settles a transport that ignores abort within its deadline', async () => {
    const fetcher = vi.fn(() => new Promise<Response>(() => {}));
    await expect(make(fetcher).generate({ prompt: 'test', timeoutMs: 30 })).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
  }, 750);

  it('enforces the deadline during response body consumption', async () => {
    const fetcher = vi.fn(async () => new Response(new ReadableStream({ start() {} })));
    await expect(make(fetcher).generate({ prompt: 'test', timeoutMs: 30 })).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
  }, 750);

  it('retains caller cancellation during body consumption', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start() {
              setTimeout(() => controller.abort(), 20);
            },
          }),
        ),
    );
    await expect(
      make(fetcher).generate({ prompt: 'test', signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  }, 750);

  it('does not forward a credential through HTTP redirects', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.redirect !== 'error') throw new Error('unsafe redirect policy');
      return Response.json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] });
    });
    await expect(make(fetcher).generate({ prompt: 'test' })).resolves.toMatchObject({ text: 'ok' });
  });

  it('does not surface arbitrary transport error content', async () => {
    const fetcher = vi.fn(async () => {
      throw new Error('private-request-marker');
    });
    const error = await make(fetcher)
      .generate({ prompt: 'test' })
      .catch((err: unknown) => err);
    expect(error).toMatchObject({ code: MODEL_ERROR_CODES.unavailable });
    expect(String(error)).not.toContain('private-request-marker');
  });

  it.each([null, { candidates: {} }, { candidates: [{ content: { parts: {} } }] }])(
    'classifies a structurally malformed JSON body',
    async (payload) => {
      await expect(
        make(vi.fn(async () => Response.json(payload))).generate({ prompt: 'test' }),
      ).rejects.toMatchObject({ code: MODEL_ERROR_CODES.malformed });
    },
  );
});

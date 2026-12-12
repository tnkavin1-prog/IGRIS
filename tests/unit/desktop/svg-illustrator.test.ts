import { describe, it, expect, vi } from 'vitest';
import {
  generateIllustration,
  validateIllustration,
  isSvgRequest,
  SVG_MODEL,
  SVG_DESIGN_BRIEF,
} from '../../../apps/desktop-hud/src/main/svg-illustrator.js';

const good =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 640"><defs><linearGradient id="body"><stop offset="0" stop-color="#1c638d"/><stop offset="1" stop-color="#82d9fd"/></linearGradient></defs><path d="M220 160V460Q480 560 740 460V160" fill="url(#body)"/><ellipse cx="480" cy="160" rx="260" ry="90" fill="#a9e7ff"/></svg>';
const response = (svg: string) =>
  new Response(
    JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: svg }] } }] }),
  );
describe('dedicated SVG illustration engine', () => {
  it('validates complete 3D-style geometry and gradients', () =>
    expect(validateIllustration(good)).toContain('linearGradient'));
  it.each([
    '<svg><path></svg>',
    '<svg viewBox="0 0 10 10"></svg>',
    '<svg viewBox="0 0 10 10"><script>bad()</script></svg>',
    '<svg viewBox="0 0 10 10"><rect fill="url(https://example.org/x)"/></svg>',
    '<svg viewBox="0 0 10 10"><rect fill="url(#missing)"/></svg>',
    '<svg viewBox="0 0 0 10"><rect/></svg>',
  ])('rejects unsafe or incomplete SVG %s', (svg) => expect(validateIllustration(svg)).toBeNull());
  it('routes explicit SVG requests but not ordinary image searches', () => {
    expect(isSvgRequest('Create a 3D cylinder SVG')).toBe(true);
    expect(isSvgRequest('Show me photos of cylinders')).toBe(false);
  });
  it('uses one free-eligible text model, repairs malformed output once, and sends a design brief', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response('<svg><path></svg>'))
      .mockResolvedValueOnce(response(good));
    expect(
      await generateIllustration(
        'test-key',
        'Illustrate a cylinder',
        new AbortController().signal,
        fetcher,
      ),
    ).toContain('ellipse');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[0]?.[0])).toContain(SVG_MODEL + ':generateContent');
    expect(fetcher.mock.calls[0]?.[1]?.body).toContain('Illustrate a cylinder');
    expect(SVG_DESIGN_BRIEF).toContain('shaded faces');
    expect(fetcher.mock.calls[1]?.[1]?.body).toContain('Previous attempt failed');
  });
  it('settles a stalled illustration request when cancelled without retrying', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));
    const pending = generateIllustration('test-key', 'Draw a diagram', controller.signal, fetcher);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  }, 1000);
  it('does not fall back to a different model after quota failure', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(
      generateIllustration('test-key', 'Draw a diagram', new AbortController().signal, fetcher),
    ).rejects.toThrow('No paid fallback');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

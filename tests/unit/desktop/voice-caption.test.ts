import { describe, it, expect, vi } from 'vitest';
import {
  pcmToWav,
  transcribeVoiceCaption,
  CAPTION_MODEL,
  MAX_CAPTION_PCM_BYTES,
} from '../../../apps/desktop-hud/src/main/voice-caption.js';
import { enableStrictFreeTier } from '../../../apps/desktop-hud/src/main/free-tier-verifier.js';
const reply = (x: unknown) =>
  new Response(JSON.stringify(x), { status: 200, headers: { 'Content-Type': 'application/json' } });
describe('independent audio caption transport', () => {
  it('encodes lossless 16kHz mono PCM and rejects oversized or invalid data', () => {
    const pcm = Buffer.from([1, 2, 3, 4]);
    const wav = pcmToWav(pcm);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.readUInt32LE(40)).toBe(4);
    expect(wav.subarray(44)).toEqual(pcm);
    expect(() => pcmToWav(Buffer.alloc(1))).toThrow();
    expect(() => pcmToWav(Buffer.alloc(MAX_CAPTION_PCM_BYTES + 2))).toThrow();
  });
  it('blocks all generation without billing read authorization', async () => {
    enableStrictFreeTier();
    vi.stubEnv('IGRIS_GOOGLE_BILLING_READ_TOKEN', '');
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetcher);
    try {
      await expect(
        transcribeVoiceCaption(Buffer.alloc(2000), 'fixture-key', new AbortController().signal),
      ).rejects.toThrow('Read-only');
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
  it('uses the same key with the bounded audio-only REST caption request after explicit billing proof', async () => {
    enableStrictFreeTier();
    vi.stubEnv('IGRIS_GOOGLE_BILLING_READ_TOKEN', 'fixture-oauth');
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply({ parent: 'projects/123/locations/global' }))
      .mockResolvedValueOnce(reply({ billingEnabled: false, billingAccountName: '' }))
      .mockResolvedValueOnce(
        reply({
          candidates: [
            { content: { parts: [{ text: JSON.stringify({ transcript: 'தமிழ் and English' }) }] } },
          ],
        }),
      );
    vi.stubGlobal('fetch', f);
    try {
      const pcm = Buffer.from([1, 2, 3, 4]);
      expect(await transcribeVoiceCaption(pcm, 'fixture-key', new AbortController().signal)).toBe(
        'தமிழ் and English',
      );
      expect(f).toHaveBeenCalledTimes(3);
      const [url, opts] = f.mock.calls[2]!;
      expect(String(url)).toContain('/models/' + CAPTION_MODEL + ':generateContent');
      const body = JSON.parse(String(opts?.body));
      const parts = body.contents[0].parts;
      expect(parts[0].text).toContain('Never translate');
      expect(parts[1].inlineData.mimeType).toBe('audio/wav');
      expect(Buffer.from(parts[1].inlineData.data, 'base64').subarray(44)).toEqual(pcm);
      expect(body.tools).toBeUndefined();
      expect(opts?.redirect).toBe('error');
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

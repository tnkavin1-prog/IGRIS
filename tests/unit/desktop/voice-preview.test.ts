import { describe, it, expect, vi } from 'vitest';
import { VOICES } from '@gbl/shared';
import { fetchVoicePreview } from '../../../apps/desktop-hud/src/main/voice-preview.js';

describe('public voice previews', () => {
  const wav = Buffer.alloc(48);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(40, 4);
  wav.write('WAVE', 8);
  it('has 30 unique voices and uses only fixed public paths including Aoede spelling', async () => {
    expect(new Set(VOICES.map((v) => v.id)).size).toBe(30);
    const fetcher = vi.fn(
      async (_url: string, _options: RequestInit) =>
        new Response(wav, { headers: { 'content-type': 'audio/vnd.wave' } }),
    );
    const result = await fetchVoicePreview('Aoede', fetcher as typeof fetch);
    expect(result).toEqual(wav.toString('base64'));
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      'https://firebase.google.com/static/docs/ai-logic/audio/voices/chirp3-hd-aoeda.wav',
    );
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
    });
  });
  it('rejects arbitrary input before requesting anything', async () => {
    const fetcher = vi.fn();
    await expect(fetchVoicePreview('../Kore', fetcher)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('rejects invalid audio and oversized bodies', async () => {
    await expect(fetchVoicePreview('Kore', async () => new Response('html'))).rejects.toThrow();
    await expect(
      fetchVoicePreview(
        'Kore',
        async () =>
          new Response(wav, {
            headers: { 'content-length': '3000000', 'content-type': 'audio/wav' },
          }),
      ),
    ).rejects.toThrow();
  });
});

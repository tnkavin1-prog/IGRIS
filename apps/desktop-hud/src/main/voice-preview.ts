import { VOICES } from '@gbl/shared';

// Public reference recordings linked by Google's Firebase Gemini voice guide.
// They are Chirp 3 HD samples, not dynamically generated Gemini Live audio.
const MAX_BYTES = 1024 * 1024;
export async function fetchVoicePreview(
  voice: unknown,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  if (typeof voice !== 'string' || !VOICES.some((item) => item.id === voice))
    throw new Error('Unknown voice');
  const name = voice === 'Aoede' ? 'aoeda' : voice.toLowerCase();
  const response = await fetcher(
    'https://firebase.google.com/static/docs/ai-logic/audio/voices/chirp3-hd-' + name + '.wav',
    {
      signal: AbortSignal.timeout(12000),
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
    },
  );
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get('content-length') || 0) > MAX_BYTES ||
    !/^audio\/(?:wav|x-wav|wave|vnd\.wave)(?:;|$)/i.test(response.headers.get('content-type') || '')
  )
    throw new Error('Voice sample unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.length;
      if (total > MAX_BYTES) throw new Error('Voice sample too large');
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const audio = Buffer.concat(chunks);
  if (
    audio.length < 44 ||
    audio.toString('ascii', 0, 4) !== 'RIFF' ||
    audio.toString('ascii', 8, 12) !== 'WAVE'
  )
    throw new Error('Invalid audio sample');
  return audio.toString('base64');
}

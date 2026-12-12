import { awaitWithSignal } from './live-transport.js';

/** Read an untrusted HTTP body incrementally with a hard byte limit and abort deadline. */
export async function readBoundedBody(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Buffer> {
  signal.throwIfAborted();
  const length = Number(response.headers.get('content-length') ?? 0);
  if (length > maxBytes || !response.body)
    throw new Error('Response body exceeds its limit or is unavailable.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await awaitWithSignal(reader.read(), signal);
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) throw new Error('Response body exceeds its limit.');
      chunks.push(part.value);
    }
    signal.throwIfAborted();
    return Buffer.concat(chunks, bytes);
  } finally {
    // Do not let a broken underlying cancellation handler hold the caller open.
    void reader.cancel().catch(() => undefined);
  }
}
export async function readBoundedJson(
  response: Response,
  signal: AbortSignal,
  maxBytes = 4 * 1024 * 1024,
): Promise<unknown> {
  return JSON.parse((await readBoundedBody(response, signal, maxBytes)).toString('utf8'));
}

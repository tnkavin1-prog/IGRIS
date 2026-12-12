// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DownloadManager } from '../../../apps/desktop-hud/src/main/download-manager.js';
import {
  BoundedToolQueue,
  ProviderHealthMonitor,
  computeAdaptiveCaptureIntervalMs,
} from '../../../apps/desktop-hud/src/main/live-transport.js';
import {
  readZipEntries,
  ZipFormatError,
} from '../../../apps/desktop-hud/src/main/document-reader.js';
import { sanitizeSvg } from '../../../apps/desktop-hud/src/renderer/obsidian/svg-sanitize.js';

describe('IGRIS Hardening Regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('cancels active downloads cleanly via cancelAll and leaves zero active slots', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'igris-dl-'));
    try {
      const dm = new DownloadManager(dir);
      vi.spyOn(
        DownloadManager as unknown as { validateUrl: (u: string) => Promise<void> },
        'validateUrl',
      ).mockResolvedValue();
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          return await new Promise<Response>((_resolve, reject) => {
            if (init?.signal?.aborted) {
              reject(new DOMException('Aborted', 'AbortError'));
              return;
            }
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          });
        }),
      );

      const dlPromise = dm.downloadFile('https://example.com/large.bin', {
        maxRetries: 1,
        timeoutMs: 10_000,
      });

      await new Promise((r) => setTimeout(r, 30));
      dm.cancelAll();
      const result = await dlPromise;
      expect(result.ok).toBe(false);
      expect(result.error).toBe('Download cancelled');
      expect(dm.getActiveDownloadCount()).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('scopes inline SVG <style> rules so styles cannot leak globally', () => {
    const input =
      '<svg xmlns="http://www.w3.org/2000/svg"><style>body { display: none; } rect { fill: red; }</style><rect width="10" height="10"/></svg>';
    const { svg } = sanitizeSvg(input);
    expect(svg).toContain('data-svg-scope="s');
    expect(svg).not.toMatch(/\bbody\s*\{/);
    expect(svg).toMatch(/\[data-svg-scope="s\d+"\]\s+rect/);
  });

  it('rejects oversized ZIP buffers in document-reader', () => {
    const huge = Buffer.alloc(21 * 1024 * 1024);
    expect(() => readZipEntries(huge)).toThrow(ZipFormatError);
  });

  it('enforces bounded tool queue capacity and cancellation propagation', async () => {
    const queue = new BoundedToolQueue(2);
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });

    const p1 = queue.enqueue(async () => {
      await firstGate;
    });
    const p2 = queue.enqueue(async () => {});
    const p3 = queue.enqueue(async () => {});

    expect(p1.accepted).toBe(true);
    expect(p2.accepted).toBe(true);
    expect(p3.accepted).toBe(false);
    await expect(p3.done).resolves.toBeUndefined();

    queue.cancelAll();
    releaseFirst();
    await Promise.all([p1.done, p2.done]);
    expect(queue.pendingCount).toBe(0);
  });

  it('tracks provider health states and adaptive capture intervals', () => {
    const health = new ProviderHealthMonitor();
    health.recordAck('gemini-live', 42);
    expect(health.getSnapshot('gemini-live').state).toBe('healthy');
    expect(health.getSnapshot('gemini-live').avgLatencyMs).toBe(42);

    health.recordFailure('gemini-live', 'err1');
    health.recordFailure('gemini-live', 'err2');
    expect(health.getSnapshot('gemini-live').state).toBe('degraded');

    health.recordFailure('gemini-live', 'err3');
    health.recordFailure('gemini-live', 'err4');
    health.recordFailure('gemini-live', 'err5', true);
    expect(health.getSnapshot('gemini-live').state).toBe('unhealthy');
    expect(health.getSnapshot('gemini-live').deliveriesDropped).toBe(1);

    expect(
      computeAdaptiveCaptureIntervalMs({
        baseIntervalMs: 1000,
        backpressured: true,
        memoryPressure: 'critical',
        windowVisible: false,
      }),
    ).toBe(10000);
  });
});

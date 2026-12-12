import { afterEach, describe, expect, it, vi } from 'vitest';
import { withTimeout, waitForCondition } from '../../../apps/desktop-hud/src/main/reliability.js';

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});
describe('Reliability deadlines', () => {
  it('clears the deadline immediately after a successful operation', async () => {
    vi.useFakeTimers();
    expect(await withTimeout(Promise.resolve(42), 10000, 'fixture')).toBe(42);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('clears the deadline immediately after an operation rejects', async () => {
    vi.useFakeTimers();
    await expect(
      withTimeout(Promise.reject(new Error('fixture')), 10000, 'fixture'),
    ).rejects.toThrow('fixture');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('polling respects its deadline even if the check stalls indefinitely', async () => {
    vi.useFakeTimers();
    const result = waitForCondition(() => new Promise<true>(() => {}), {
      timeoutMs: 500,
      intervalMs: 100,
    });
    await vi.advanceTimersByTimeAsync(500);
    const outcome = await Promise.race([result, Promise.resolve('still waiting')]);
    expect(outcome).toMatchObject({ found: false, attempts: 1 });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { CDPClient } from '../../../apps/desktop-hud/src/main/cdp-client.js';

const tab = {
  id: 'tab1',
  type: 'page',
  title: 'Test',
  url: 'https://example.test',
  webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/tab1',
};

describe('CDP tracking lifecycle regression', () => {
  const clients: CDPClient[] = [];
  function create() {
    const client = new CDPClient();
    clients.push(client);
    return client;
  }
  afterEach(() => {
    clients.splice(0).forEach((client) => client.stopTracking());
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('continues polling and stops cleanly', async () => {
    vi.useFakeTimers();
    const client = create();
    const list = vi.spyOn(client, 'listTabs').mockResolvedValue([tab]);
    vi.spyOn(client, 'findActiveTab').mockResolvedValue(tab);
    client.startTracking(100);
    await vi.advanceTimersByTimeAsync(350);
    expect(list).toHaveBeenCalledTimes(4);
    client.stopTracking();
    await vi.advanceTimersByTimeAsync(500);
    expect(list).toHaveBeenCalledTimes(4);
  });

  it('does not multiply polls on duplicate starts and resumes', async () => {
    vi.useFakeTimers();
    const client = create();
    const list = vi.spyOn(client, 'listTabs').mockResolvedValue([tab]);
    vi.spyOn(client, 'findActiveTab').mockResolvedValue(tab);
    client.startTracking(100);
    client.startTracking(100);
    await vi.advanceTimersByTimeAsync(50);
    expect(list).toHaveBeenCalledTimes(1);
    client.suspendTracking();
    await vi.advanceTimersByTimeAsync(500);
    expect(list).toHaveBeenCalledTimes(1);
    client.resumeTracking();
    client.resumeTracking();
    await vi.advanceTimersByTimeAsync(250);
    expect(list).toHaveBeenCalledTimes(4);
  });

  it('backs off when the browser is disconnected', async () => {
    vi.useFakeTimers();
    const client = create();
    const list = vi.spyOn(client, 'listTabs').mockResolvedValue([]);
    client.startTracking(100);
    await vi.advanceTimersByTimeAsync(999);
    expect(list).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(list).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(list).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('discards stale results across stop and restart without overlapping polls', async () => {
    vi.useFakeTimers();
    const client = create();
    let resolveOld!: (value: (typeof tab)[]) => void;
    const old = new Promise<(typeof tab)[]>((resolve) => {
      resolveOld = resolve;
    });
    const fresh = { ...tab, id: 'fresh' };
    const list = vi.spyOn(client, 'listTabs').mockReturnValueOnce(old).mockResolvedValue([fresh]);
    vi.spyOn(client, 'findActiveTab').mockImplementation(async (tabs) => tabs?.[0] ?? null);
    const active = vi.fn();
    client.on('active-tab-changed', active);
    client.startTracking(100);
    await vi.advanceTimersByTimeAsync(0);
    client.stopTracking();
    client.startTracking(100);
    await vi.advanceTimersByTimeAsync(500);
    expect(list).toHaveBeenCalledTimes(1);
    resolveOld([tab]);
    await vi.advanceTimersByTimeAsync(5);
    expect(list).toHaveBeenCalledTimes(2);
    expect(active).toHaveBeenCalledTimes(1);
    expect(active).toHaveBeenCalledWith(fresh);
  });
});

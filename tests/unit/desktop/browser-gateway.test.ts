import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BrowserGateway,
  NEW_TAB_URL,
  isChromeProfilePicker,
  isSafeChromeProfileDirectory,
  normalizeBrowserUrl,
  readChromeLastUsedProfile,
  type BrowserGatewayDeps,
} from '../../../apps/desktop-hud/src/main/browser-gateway.js';
import type { CDPClient } from '../../../apps/desktop-hud/src/main/cdp-client.js';
import type { AppManagerService } from '../../../apps/desktop-hud/src/main/app-manager.js';
import type { NativeInputService } from '../../../apps/desktop-hud/src/main/native-input.js';
import type { ChromeTabInfo, WindowItem } from '../../../apps/desktop-hud/src/main/types.js';

const chromeWindow: WindowItem = {
  hwnd: 42,
  title: 'Existing tab - Google Chrome',
  processName: 'chrome',
  pid: 420,
  isVisible: true,
  isIconic: false,
};

const pickerWindow: WindowItem = {
  hwnd: 264014,
  title: 'Google Chrome',
  processName: 'chrome',
  pid: 14272,
  isVisible: true,
  isIconic: false,
};

function tabElements(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    name: `Tab ${index + 1}`,
    automationId: '',
    controlType: 'TabItem',
    x: index * 120,
    y: 0,
    width: 120,
    height: 32,
    isEnabled: true,
  }));
}

function harness(options: { debug?: boolean; windows?: WindowItem[]; tabCounts?: number[] } = {}) {
  const cdp = {
    listTabs: vi.fn(async (): Promise<ChromeTabInfo[]> => []),
    createTab: vi.fn(async (): Promise<ChromeTabInfo | null> => null),
    navigate: vi.fn(async (): Promise<{ ok: boolean; url: string }> => ({ ok: true, url: '' })),
    closeTab: vi.fn(async (): Promise<boolean> => true),
    getActiveTab: vi.fn(async (): Promise<ChromeTabInfo | null> => null),
  };
  const apps = {
    listRunningWindows: vi.fn(async (): Promise<WindowItem[]> => options.windows ?? [chromeWindow]),
    focusWindow: vi.fn(async (): Promise<boolean> => true),
    runSystemCommand: vi.fn(async () => ({ ok: false, stdout: '', stderr: '' })),
  };
  const tabCounts = [...(options.tabCounts ?? [1, 2])];
  const input = {
    sendHotkey: vi.fn(async (_keys: string): Promise<boolean> => true),
    typeText: vi.fn(async (_text: string): Promise<boolean> => true),
    findUIElements: vi.fn(async (_key: string) =>
      tabElements(tabCounts.length > 1 ? (tabCounts.shift() ?? 0) : (tabCounts[0] ?? 0)),
    ),
  };
  const spawnImpl = vi.fn();
  const gateway = new BrowserGateway({
    cdpClient: cdp as unknown as CDPClient,
    appManager: apps as unknown as AppManagerService,
    nativeInput: input as unknown as NativeInputService,
    isDebugPortAlive: async () => options.debug ?? false,
    resolveChromeExe: async () => 'C:/Chrome/chrome.exe',
    resolveChromeProfile: async () => 'Profile 2',
    spawnImpl,
    sleep: async () => undefined,
  });
  return { gateway, cdp, apps, input, spawnImpl };
}

function makeGateway(
  harnessed: ReturnType<typeof harness>,
  extra: Partial<BrowserGatewayDeps> = {},
): BrowserGateway {
  return new BrowserGateway({
    cdpClient: harnessed.cdp as unknown as CDPClient,
    appManager: harnessed.apps as unknown as AppManagerService,
    nativeInput: harnessed.input as unknown as NativeInputService,
    spawnImpl: harnessed.spawnImpl,
    resolveChromeExe: async () => 'C:/Chrome/chrome.exe',
    resolveChromeProfile: async () => 'Profile 2',
    sleep: async () => undefined,
    ...extra,
  });
}

describe('BrowserGateway', () => {
  it('restores a hidden Chrome main window before launching another process', async () => {
    const { apps, cdp, input, spawnImpl } = harness({ windows: [] });
    const recovery = vi.fn(async () => ({
      status: 'recovered' as const,
      hwnd: 42,
      pid: 420,
      windowTitle: 'Google Chrome',
    }));
    const gateway = new BrowserGateway({
      cdpClient: cdp as any,
      appManager: apps as any,
      nativeInput: input as any,
      recoverHiddenChrome: recovery,
      spawnImpl,
      resolveChromeExe: async () => null,
    });
    expect(await gateway.focusOrLaunch()).toMatchObject({
      success: true,
      verified: true,
      strategy: 'ui-attach',
      windowTitle: 'Google Chrome',
    });
    expect(recovery).toHaveBeenCalledTimes(1);
    expect(spawnImpl).not.toHaveBeenCalled();
  });
  it('does not launch or send keys when hidden window recovery is ambiguous', async () => {
    const { apps, cdp, input, spawnImpl } = harness({ windows: [] });
    const recovery = vi.fn(async () => ({
      status: 'blocked' as const,
      error: 'Multiple hidden windows',
    }));
    const gateway = new BrowserGateway({
      cdpClient: cdp as any,
      appManager: apps as any,
      nativeInput: input as any,
      recoverHiddenChrome: recovery,
      spawnImpl,
      resolveChromeExe: async () => null,
    });
    expect(await gateway.focusOrLaunch()).toMatchObject({
      success: false,
      verified: false,
      error: 'Multiple hidden windows',
    });
    expect(recovery).toHaveBeenCalledTimes(1);
    expect(spawnImpl).not.toHaveBeenCalled();
    expect(input.sendHotkey).not.toHaveBeenCalled();
  });
  it('restores a hidden Chrome window instead of launching when opening a tab', async () => {
    let windows: WindowItem[] = [];
    const harnessed = harness({ windows: [] });
    harnessed.apps.listRunningWindows.mockImplementation(async () => windows);
    const recovery = vi.fn(async () => {
      windows = [chromeWindow];
      return {
        status: 'recovered' as const,
        hwnd: 42,
        pid: 420,
        windowTitle: 'Google Chrome',
      };
    });
    const gateway = makeGateway(harnessed, { recoverHiddenChrome: recovery });

    const result = await gateway.openTab('example.com');

    expect(result).toMatchObject({
      success: true,
      strategy: 'ui-attach',
      windowTitle: 'Existing tab - Google Chrome',
    });
    expect(result.message).toContain('Exactly one new Chrome tab was observed');
    expect(recovery).toHaveBeenCalledTimes(1);
    expect(harnessed.spawnImpl).not.toHaveBeenCalled();
    expect(harnessed.input.sendHotkey.mock.calls.map((call) => call[0])).toEqual([
      'Ctrl+T',
      'Enter',
    ]);
  });

  it('refuses to open a tab when hidden Chrome recovery is ambiguous', async () => {
    const harnessed = harness({ windows: [] });
    const gateway = makeGateway(harnessed, {
      recoverHiddenChrome: async () => ({
        status: 'blocked',
        error: 'Ambiguous hidden Chrome windows',
      }),
    });

    const result = await gateway.openTab();

    expect(result).toMatchObject({
      success: false,
      verified: false,
      error: 'Ambiguous hidden Chrome windows',
    });
    expect(harnessed.spawnImpl).not.toHaveBeenCalled();
    expect(harnessed.input.sendHotkey).not.toHaveBeenCalled();
  });

  it('recovers a hidden Chrome singleton while waiting for a launched window', async () => {
    let windows: WindowItem[] = [];
    let clock = 0;
    const harnessed = harness({ windows: [] });
    harnessed.apps.listRunningWindows.mockImplementation(async () => windows);
    const recovery = vi.fn(async () => {
      // The first lookup (before spawning) sees no hidden window; the second
      // lookup during the launch wait finds the hidden singleton.
      if (recovery.mock.calls.length === 1) return { status: 'absent' as const };
      windows = [chromeWindow];
      return {
        status: 'recovered' as const,
        hwnd: 42,
        pid: 420,
        windowTitle: 'Google Chrome',
      };
    });

    const gateway = makeGateway(harnessed, {
      recoverHiddenChrome: recovery,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });

    const result = await gateway.openTab();

    expect(result).toMatchObject({
      success: true,
      strategy: 'ui-attach',
      windowTitle: 'Existing tab - Google Chrome',
    });
    expect(result.message).toContain('Restored an existing hidden Chrome window');
    expect(harnessed.spawnImpl).toHaveBeenCalledTimes(1);
    expect(recovery).toHaveBeenCalledTimes(2);
    expect(harnessed.input.sendHotkey).toHaveBeenCalledWith('Ctrl+T');
  });

  it('stops a blind launch wait at the deadline without spawning twice', async () => {
    let clock = 0;
    const harnessed = harness({ windows: [] });
    harnessed.apps.listRunningWindows.mockImplementation(async () => []);
    const gateway = makeGateway(harnessed, {
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });

    const result = await gateway.openTab();

    expect(result).toMatchObject({ success: false, strategy: 'launch', verified: false });
    expect(result.error).toContain('no visible browser window appeared within 25 seconds');
    expect(result.error).toContain('No second Chrome process was launched');
    expect(harnessed.spawnImpl).toHaveBeenCalledTimes(1);
    expect(harnessed.input.sendHotkey).not.toHaveBeenCalled();
  });

  it('normalizes an empty request to a blank new tab', () => {
    expect(normalizeBrowserUrl()).toBe(NEW_TAB_URL);
    expect(normalizeBrowserUrl('example.com')).toBe('https://example.com');
  });

  it('opens one tab through CDP for concurrent and immediate duplicate commands', async () => {
    const { gateway, cdp, input } = harness({ debug: true });
    cdp.createTab.mockResolvedValue({
      id: 'tab-1',
      title: 'New Tab',
      url: 'about:blank',
      type: 'page',
      webSocketDebuggerUrl: 'ws://tab-1',
    });

    const [first, second] = await Promise.all([gateway.openTab(), gateway.openTab()]);
    const third = await gateway.openTab();

    expect(first).toMatchObject({ success: true, strategy: 'cdp', tabId: 'tab-1' });
    expect(second).toMatchObject({ deduplicated: true, tabId: 'tab-1' });
    expect(third).toMatchObject({ deduplicated: true, tabId: 'tab-1' });
    expect(cdp.createTab).toHaveBeenCalledTimes(1);
    expect(input.sendHotkey).not.toHaveBeenCalled();
  });

  it('attaches to the existing Chrome window and sends Ctrl+T exactly once', async () => {
    const { gateway, apps, input, spawnImpl } = harness();

    const [first, second] = await Promise.all([gateway.openTab(), gateway.openTab()]);

    expect(first).toMatchObject({ success: true, strategy: 'ui-attach', verified: true });
    expect(second).toMatchObject({ deduplicated: true });
    expect(apps.focusWindow).toHaveBeenCalledWith(42);
    expect(input.sendHotkey).toHaveBeenCalledTimes(1);
    expect(input.sendHotkey).toHaveBeenCalledWith('Ctrl+T');
    expect(input.typeText).not.toHaveBeenCalled();
    expect(spawnImpl).not.toHaveBeenCalled();
  });

  it('reports acknowledged input without claiming verification when UI Automation is unavailable', async () => {
    const { gateway } = harness({ tabCounts: [0] });

    const result = await gateway.openTab();

    expect(result).toMatchObject({
      success: true,
      verified: false,
      verification: 'input-acknowledged',
    });
  });

  it('does not claim success or retry when Ctrl+T is not acknowledged', async () => {
    const { gateway, input } = harness();
    input.sendHotkey.mockResolvedValueOnce(false);

    const first = await gateway.openTab();
    const duplicate = await gateway.openTab();

    expect(first).toMatchObject({ success: false, verified: false });
    expect(duplicate).toMatchObject({ success: false, deduplicated: true });
    expect(input.sendHotkey).toHaveBeenCalledTimes(1);
    expect(input.typeText).not.toHaveBeenCalled();
  });

  it('preserves a partial new-tab failure without issuing another mutation', async () => {
    const { gateway, input } = harness();
    input.typeText.mockResolvedValueOnce(false);

    const first = await gateway.openTab('example.com');
    const duplicate = await gateway.openTab('example.com');

    expect(first).toMatchObject({ success: false, verified: false });
    expect(first.error).toContain('may already be open');
    expect(duplicate).toMatchObject({ success: false, deduplicated: true });
    expect(input.sendHotkey).toHaveBeenCalledTimes(1);
    expect(input.sendHotkey).toHaveBeenCalledWith('Ctrl+T');
    expect(input.typeText).toHaveBeenCalledTimes(1);
  });

  it('rejects an unexpected observed tab-count change instead of guessing success', async () => {
    const { gateway, input } = harness({ tabCounts: [2, 2] });

    const result = await gateway.openTab();

    expect(result).toMatchObject({
      success: false,
      verified: false,
      verification: 'tab-count',
    });
    expect(input.sendHotkey).toHaveBeenCalledTimes(1);
  });

  it('uses Ctrl+L rather than creating a tab for navigation', async () => {
    const { gateway, input } = harness();

    const result = await gateway.navigate('example.com');

    expect(result).toMatchObject({ success: true, strategy: 'ui-attach' });
    expect(input.sendHotkey.mock.calls.map((call) => call[0])).toEqual(['Ctrl+L', 'Enter']);
    expect(input.typeText).toHaveBeenCalledWith('https://example.com');
    expect(result).toMatchObject({
      verified: false,
      verification: 'input-acknowledged',
    });
  });

  it('reports partial navigation when Enter is not acknowledged', async () => {
    const { gateway, input } = harness();
    input.sendHotkey.mockImplementation(async (key) => key !== 'Enter');

    const result = await gateway.navigate('example.com');

    expect(result).toMatchObject({ success: false, verified: false });
    expect(result.error).toContain('Enter');
    expect(input.sendHotkey.mock.calls.map((call) => call[0])).toEqual(['Ctrl+L', 'Enter']);
    expect(input.typeText).toHaveBeenCalledTimes(1);
  });

  it('launches the normal Chrome profile only when no Chrome window exists', async () => {
    let windows: WindowItem[] = [];
    const { gateway, apps, input, spawnImpl } = harness({ windows });
    apps.listRunningWindows.mockImplementation(async () => windows);
    spawnImpl.mockImplementation(() => {
      windows = [chromeWindow];
    });

    const result = await gateway.openTab();

    expect(result).toMatchObject({ success: true, strategy: 'launch' });
    expect(spawnImpl).toHaveBeenCalledTimes(1);
    expect(spawnImpl).toHaveBeenCalledWith('C:/Chrome/chrome.exe', [
      '--profile-directory=Profile 2',
      '--new-window',
      NEW_TAB_URL,
    ]);
    expect(spawnImpl.mock.calls[0]?.[1]).not.toContain('--remote-debugging-port=9222');
    expect(input.sendHotkey).not.toHaveBeenCalled();
  });

  it('treats the profile picker as absent and launches a real browser window', async () => {
    let windows: WindowItem[] = [pickerWindow];
    const harnessed = harness({ windows: [pickerWindow] });
    harnessed.apps.listRunningWindows.mockImplementation(async () => windows);
    harnessed.spawnImpl.mockImplementation(() => {
      windows = [pickerWindow, chromeWindow];
    });
    const gateway = makeGateway(harnessed);

    const result = await gateway.openTab();

    expect(result).toMatchObject({ success: true, strategy: 'launch', verified: true });
    expect(harnessed.spawnImpl).toHaveBeenCalledWith('C:/Chrome/chrome.exe', [
      '--profile-directory=Profile 2',
      '--new-window',
      NEW_TAB_URL,
    ]);
    // Ctrl+T into the picker would be a silent no-op reported as success.
    expect(harnessed.input.sendHotkey).not.toHaveBeenCalled();
    expect(harnessed.apps.focusWindow).not.toHaveBeenCalledWith(pickerWindow.hwnd);
  });

  it('does not focus the profile picker when asked to focus or launch Chrome', async () => {
    let windows: WindowItem[] = [pickerWindow];
    const harnessed = harness({ windows: [pickerWindow] });
    harnessed.apps.listRunningWindows.mockImplementation(async () => windows);
    harnessed.spawnImpl.mockImplementation(() => {
      windows = [pickerWindow, chromeWindow];
    });
    const gateway = makeGateway(harnessed);

    const result = await gateway.focusOrLaunch();

    expect(result).toMatchObject({ success: true, strategy: 'launch', verified: true });
    expect(harnessed.spawnImpl).toHaveBeenCalledWith('C:/Chrome/chrome.exe', [
      '--profile-directory=Profile 2',
      '--new-window',
      NEW_TAB_URL,
    ]);
    expect(harnessed.apps.focusWindow).not.toHaveBeenCalledWith(pickerWindow.hwnd);
  });

  it('omits the profile switch when no last-used profile can be read', async () => {
    let windows: WindowItem[] = [];
    const harnessed = harness({ windows: [] });
    harnessed.apps.listRunningWindows.mockImplementation(async () => windows);
    harnessed.spawnImpl.mockImplementation(() => {
      windows = [chromeWindow];
    });
    const gateway = makeGateway(harnessed, { resolveChromeProfile: async () => null });

    const result = await gateway.openTab();

    expect(result).toMatchObject({ success: true, strategy: 'launch' });
    expect(harnessed.spawnImpl).toHaveBeenCalledWith('C:/Chrome/chrome.exe', [
      '--new-window',
      NEW_TAB_URL,
    ]);
  });

  it('reads and validates the last-used Chrome profile from Local State', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'igris-chrome-profile-'));
    try {
      const statePath = join(directory, 'Local State');
      await writeFile(statePath, JSON.stringify({ profile: { last_used: 'Profile 2' } }));
      expect(await readChromeLastUsedProfile(directory)).toBe('Profile 2');

      await writeFile(
        statePath,
        JSON.stringify({ profile: { last_used: '..\\..\\Windows\\System32' } }),
      );
      expect(await readChromeLastUsedProfile(directory)).toBeNull();

      await writeFile(statePath, '{not json');
      expect(await readChromeLastUsedProfile(directory)).toBeNull();
      expect(await readChromeLastUsedProfile(join(directory, 'missing'))).toBeNull();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('recognizes only the exact profile picker title as a picker', () => {
    expect(isChromeProfilePicker(pickerWindow)).toBe(true);
    expect(isChromeProfilePicker(chromeWindow)).toBe(false);
    expect(isChromeProfilePicker({ ...pickerWindow, title: 'Google Chrome - Settings' })).toBe(
      false,
    );
    expect(isChromeProfilePicker({ ...pickerWindow, processName: 'msedge' })).toBe(false);
    expect(isSafeChromeProfileDirectory('Profile 2')).toBe(true);
    expect(isSafeChromeProfileDirectory('')).toBe(false);
    expect(isSafeChromeProfileDirectory('../escape')).toBe(false);
    expect(isSafeChromeProfileDirectory('Profile\n2')).toBe(false);
  });

  it('re-observes targets after an ambiguous CDP result instead of retrying', async () => {
    const { gateway, cdp } = harness({ debug: true });
    cdp.listTabs.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        id: 'created-despite-timeout',
        title: 'Example',
        url: 'https://example.com',
        type: 'page',
        webSocketDebuggerUrl: 'ws://created',
      },
    ]);

    const result = await gateway.openTab('example.com');

    expect(result).toMatchObject({ success: true, tabId: 'created-despite-timeout' });
    expect(cdp.createTab).toHaveBeenCalledTimes(1);
  });

  it('closes a Chrome tab via CDP when debugging port is alive', async () => {
    const { gateway, cdp } = harness({ debug: true });
    cdp.closeTab.mockResolvedValueOnce(true);

    const result = await gateway.closeTab('tab-123');

    expect(result).toMatchObject({
      success: true,
      strategy: 'cdp',
      tabId: 'tab-123',
      verified: true,
    });
    expect(cdp.closeTab).toHaveBeenCalledWith('tab-123');
  });

  it('closes active Chrome tab via Ctrl+W UI attach when CDP is unavailable', async () => {
    const { gateway, apps, input } = harness({ debug: false });

    const result = await gateway.closeTab();

    expect(result).toMatchObject({ success: true, strategy: 'ui-attach', verified: true });
    expect(apps.focusWindow).toHaveBeenCalledWith(42);
    expect(input.sendHotkey).toHaveBeenCalledWith('Ctrl+W');
  });
});

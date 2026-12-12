/**
 * BrowserGateway — the single entry point for every browser mutation.
 *
 * Exactly-once semantics for tab creation, attach-first strategy:
 *   1. CDP on 127.0.0.1:9222 when a debuggable Chrome is already running.
 *   2. Keyboard control of the user's EXISTING Chrome window (Ctrl+T /
 *      Ctrl+L) when no debug port is available — never a new instance.
 *   3. A single normal-profile Chrome launch only when no Chrome is running.
 *
 * A separate debug-profile Chrome is never spawned implicitly. Duplicate
 * commands (model retries, overlapping tools) share one execution and receive
 * the original result instead of producing extra tabs.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ChromeLauncher } from './chrome-launcher.js';
import { spawnGuiDetached } from './gui-launch.js';
import type { CDPClient } from './cdp-client.js';
import type { AppManagerService } from './app-manager.js';
import type { NativeInputService } from './native-input.js';
import type { ChromeTabInfo, WindowItem } from './types.js';

export type BrowserStrategy = 'cdp' | 'ui-attach' | 'launch';
export type BrowserVerification = 'cdp' | 'tab-count' | 'input-acknowledged' | 'window';

export interface OpenTabResult extends Record<string, unknown> {
  success: boolean;
  url: string;
  strategy?: BrowserStrategy;
  tabId?: string;
  windowTitle?: string;
  verified?: boolean;
  verification?: BrowserVerification;
  error?: string;
  message?: string;
  deduplicated?: boolean;
  dedupNote?: string;
}

export type ChromeRecoveryResult =
  | { status: 'absent' }
  | { status: 'blocked'; error: string }
  | { status: 'recovered'; hwnd: number; pid: number; windowTitle: string };

export interface BrowserGatewayDeps {
  recoverHiddenChrome?: () => Promise<ChromeRecoveryResult>;
  cdpClient: CDPClient;
  appManager: AppManagerService;
  nativeInput: NativeInputService;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  isDebugPortAlive?: () => Promise<boolean>;
  resolveChromeExe?: () => Promise<string | null>;
  /** Last-used normal-profile directory, e.g. `Profile 2`. */
  resolveChromeProfile?: () => Promise<string | null>;
  spawnImpl?: (exe: string, args: string[]) => void;
}

export const NEW_TAB_URL = 'chrome://newtab/';

/** Title of Chrome's "Who's using Chrome?" profile picker window. */
const CHROME_PROFILE_PICKER_TITLE = 'google chrome';

/**
 * Chrome's picker is a Chrome_WidgetWin_1 window titled exactly "Google
 * Chrome". It is not a browser window: Ctrl+T/Ctrl+L do nothing there, and a
 * bare chrome.exe launch hands off to it instead of opening a real window.
 */
export function isChromeProfilePicker(window: WindowItem): boolean {
  return (
    window.processName.toLowerCase() === 'chrome' &&
    window.title.trim().toLowerCase() === CHROME_PROFILE_PICKER_TITLE
  );
}

/** Validate a profile directory name before putting it on a command line. */
export function isSafeChromeProfileDirectory(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return false;
  if (value !== value.trim()) return false;
  if (/[\\/:*?"<>|]/.test(value)) return false;
  for (const char of value) {
    if ((char.codePointAt(0) ?? 0) < 0x20) return false;
  }
  return true;
}

/**
 * Read the user's last-used Chrome profile from `Local State`.
 *
 * Launching with `--profile-directory` skips the profile picker. That picker
 * is the reason a launch could "open" Chrome without ever producing a usable
 * browser window: the first bare launch shows the picker (when "Show on
 * startup" is enabled), and every later launch only re-focuses it.
 */
export async function readChromeLastUsedProfile(
  userDataDir: string | null = process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data')
    : null,
): Promise<string | null> {
  if (!userDataDir) return null;
  try {
    const raw = await readFile(join(userDataDir, 'Local State'), 'utf8');
    const state = JSON.parse(raw) as { profile?: { last_used?: unknown } };
    const lastUsed = state.profile?.last_used;
    return isSafeChromeProfileDirectory(lastUsed) ? lastUsed : null;
  } catch {
    return null;
  }
}

export function normalizeBrowserUrl(raw?: string): string {
  const input = (raw ?? '').trim();
  if (!input) return NEW_TAB_URL;
  if (/^https?:\/\//i.test(input)) return input;
  if (/^(about:|chrome:\/\/newtab)/i.test(input)) return input;
  if (/^[\w-]+(\.[\w-]+)+([/?#].*)?$/.test(input)) return `https://${input}`;
  return `https://www.google.com/search?q=${encodeURIComponent(input)}`;
}

const DEDUP_WINDOW_MS = 4000;

export class BrowserGateway {
  private cdp: CDPClient;
  private apps: AppManagerService;
  private input: NativeInputService;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private isDebugPortAlive: () => Promise<boolean>;
  private resolveChromeExe: () => Promise<string | null>;
  private resolveChromeProfile: () => Promise<string | null>;
  private spawnImpl: (exe: string, args: string[]) => void;
  private recoverHiddenChrome?: () => Promise<ChromeRecoveryResult>;

  private inflight = new Map<string, Promise<OpenTabResult>>();
  private recent = new Map<string, { at: number; result: OpenTabResult }>();
  private debugPidsCache: { at: number; pids: Set<number> } | null = null;

  constructor(deps: BrowserGatewayDeps) {
    this.cdp = deps.cdpClient;
    this.recoverHiddenChrome = deps.recoverHiddenChrome;
    this.apps = deps.appManager;
    this.input = deps.nativeInput;
    this.now = deps.now ?? (() => Date.now());
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.isDebugPortAlive = deps.isDebugPortAlive ?? (() => ChromeLauncher.isPortAvailable());
    this.resolveChromeExe =
      deps.resolveChromeExe ??
      (async () =>
        ChromeLauncher.findChromeExecutable() ?? (await ChromeLauncher.findChromeViaRegistry()));
    this.resolveChromeProfile = deps.resolveChromeProfile ?? (() => readChromeLastUsedProfile());
    this.spawnImpl =
      deps.spawnImpl ??
      ((exe, args) => {
        // Start-Process keeps the new browser visible even when the HUD was
        // itself started from a hidden window station. A direct spawn would
        // inherit SW_HIDE and create an invisible Chrome singleton.
        spawnGuiDetached(exe, args);
      });
  }

  /** Open exactly one tab. Duplicates within the window share the execution. */
  public async openTab(rawUrl?: string): Promise<OpenTabResult> {
    const url = normalizeBrowserUrl(rawUrl);
    return this.executeOnce(`open:${url}`, () => this.performOpenTab(url));
  }

  /** Navigate the current tab (CDP) or the focused existing window (Ctrl+L). */
  public async navigate(rawUrl: string, tabId?: string): Promise<OpenTabResult> {
    const url = normalizeBrowserUrl(rawUrl);
    return this.executeOnce(`navigate:${tabId ?? 'active'}:${url}`, async () => {
      if (await this.isDebugPortAlive()) {
        try {
          await this.cdp.navigate(url, tabId);
          return { success: true, url, strategy: 'cdp', verified: true };
        } catch (err) {
          return { success: false, url, strategy: 'cdp', error: (err as Error).message };
        }
      }

      const win = await this.findPreferredChromeWindow();
      if (win) return this.navigateExistingWindow(win, url);

      // A hidden Chrome singleton cannot be navigated through the window list,
      // and launching another process would hand off to the same invisible
      // browser. Restore it first; never spawn a duplicate.
      const recovery = await this.tryRecoverHiddenChrome();
      if (recovery.status === 'blocked') {
        return {
          success: false,
          url,
          strategy: 'ui-attach',
          verified: false,
          error: recovery.error,
        };
      }
      if (recovery.status === 'recovered') {
        const recoveredWindow = await this.findPreferredChromeWindow().catch(() => null);
        if (recoveredWindow) return this.navigateExistingWindow(recoveredWindow, url);
        return {
          success: false,
          url,
          strategy: 'ui-attach',
          verified: false,
          error:
            'A hidden Chrome window was restored, but it did not appear in the window list. Navigation was not attempted and no new Chrome process was launched.',
        };
      }

      return this.launchUserChrome(url);
    });
  }

  /** Navigate the focused tab of an existing, visible Chrome window. */
  private async navigateExistingWindow(win: WindowItem, url: string): Promise<OpenTabResult> {
    const focused = await this.apps.focusWindow(win.hwnd ?? win.title);
    if (!focused) {
      return {
        success: false,
        url,
        strategy: 'ui-attach',
        error: 'Chrome window exists but could not be focused.',
      };
    }
    if (!(await this.input.sendHotkey('Ctrl+L'))) {
      return {
        success: false,
        url,
        strategy: 'ui-attach',
        verified: false,
        windowTitle: win.title,
        error: 'Chrome could not acknowledge the address-bar shortcut. Navigation was not retried.',
      };
    }
    if (!(await this.input.typeText(url))) {
      return {
        success: false,
        url,
        strategy: 'ui-attach',
        verified: false,
        windowTitle: win.title,
        error:
          'The address bar was focused, but the URL could not be entered. Check Chrome before retrying.',
      };
    }
    if (!(await this.input.sendHotkey('Enter'))) {
      return {
        success: false,
        url,
        strategy: 'ui-attach',
        verified: false,
        windowTitle: win.title,
        error: 'The URL was entered, but Enter could not be sent. Check Chrome before retrying.',
      };
    }
    return {
      success: true,
      url,
      strategy: 'ui-attach',
      verified: false,
      verification: 'input-acknowledged',
      windowTitle: win.title,
      message:
        'Navigation keystrokes were acknowledged by the existing Chrome window; page navigation was not independently verified.',
    };
  }

  /** Bring Chrome to the foreground without creating any tab; launch if absent. */
  public async focusOrLaunch(): Promise<OpenTabResult> {
    return this.executeOnce('focus-or-launch', async () => {
      const win = await this.findPreferredChromeWindow();
      if (win) {
        const ok = await this.apps.focusWindow(win.hwnd ?? win.title);
        return {
          success: ok,
          url: '',
          strategy: 'ui-attach',
          windowTitle: win.title,
          verified: ok,
          message: ok
            ? 'Focused the existing Chrome window.'
            : 'Chrome window could not be focused.',
          ...(ok ? {} : { error: 'Chrome window could not be focused.' }),
        };
      }
      // The regular window list intentionally omits hidden windows. Recover an
      // existing browser before spawning another process in its normal profile.
      const recovery = await this.tryRecoverHiddenChrome();
      if (
        recovery.status === 'recovered' &&
        Number.isSafeInteger(recovery.hwnd) &&
        recovery.hwnd > 0 &&
        Number.isSafeInteger(recovery.pid) &&
        recovery.pid > 0 &&
        recovery.windowTitle
      ) {
        return {
          success: true,
          verified: true,
          url: '',
          strategy: 'ui-attach',
          verification: 'window',
          windowTitle: recovery.windowTitle,
          message: 'Restored the existing hidden Chrome window without restarting Chrome.',
        };
      }
      if (recovery.status === 'blocked') {
        return {
          success: false,
          verified: false,
          url: '',
          strategy: 'ui-attach',
          error: recovery.error,
        };
      }
      if (recovery.status === 'recovered') {
        return {
          success: false,
          verified: false,
          url: '',
          strategy: 'ui-attach',
          error: 'Chrome recovery reported a window that did not look like a real Chrome window.',
        };
      }
      return this.launchUserChrome(NEW_TAB_URL);
    });
  }

  /** Close a Chrome tab by ID (CDP) or the active tab via Ctrl+W (UI attach). */
  public async closeTab(tabId?: string): Promise<OpenTabResult> {
    return this.executeOnce(`close:${tabId ?? 'active'}`, async () => {
      if (await this.isDebugPortAlive()) {
        try {
          if (tabId) {
            const ok = await this.cdp.closeTab(tabId);
            return { success: ok, url: '', strategy: 'cdp', tabId, verified: ok };
          }
          const active = await this.cdp.getActiveTab();
          if (active) {
            const ok = await this.cdp.closeTab(active.id);
            return {
              success: ok,
              url: active.url,
              strategy: 'cdp',
              tabId: active.id,
              verified: ok,
            };
          }
        } catch {
          // Fall through to UI attach
        }
      }

      const win = await this.findPreferredChromeWindow();
      if (!win) {
        return {
          success: false,
          url: '',
          strategy: 'ui-attach',
          error: 'No Chrome window found to close tab in.',
        };
      }

      const focused = await this.apps.focusWindow(win.hwnd ?? win.title);
      if (!focused) {
        return {
          success: false,
          url: '',
          strategy: 'ui-attach',
          error: 'Chrome window exists but could not be focused.',
        };
      }

      const ok = await this.input.sendHotkey('Ctrl+W');
      if (!ok) {
        return {
          success: false,
          url: '',
          strategy: 'ui-attach',
          verified: false,
          windowTitle: win.title,
          error: 'Chrome could not acknowledge Ctrl+W to close tab.',
        };
      }

      return {
        success: true,
        url: '',
        strategy: 'ui-attach',
        verified: true,
        windowTitle: win.title,
        message: 'Successfully closed the current tab in Chrome using Ctrl+W.',
      };
    });
  }

  private async performOpenTab(url: string): Promise<OpenTabResult> {
    if (await this.isDebugPortAlive()) {
      const before = await this.cdp.listTabs().catch(() => [] as ChromeTabInfo[]);
      const target = url === NEW_TAB_URL ? 'about:blank' : url;
      const tab = await this.cdp.createTab(target);
      if (tab?.id) {
        return { success: true, url, strategy: 'cdp', tabId: tab.id, verified: true };
      }
      // The create may have succeeded despite a timeout: re-list before
      // declaring failure so a retry can never produce a second tab.
      const after = await this.cdp.listTabs().catch(() => []);
      const created = after.find((t) => !before.some((b) => b.id === t.id));
      if (created) {
        return { success: true, url, strategy: 'cdp', tabId: created.id, verified: true };
      }
      return {
        success: false,
        url,
        strategy: 'cdp',
        error:
          'Chrome debugging port is reachable but tab creation failed. No alternative window was opened, to avoid duplicate tabs.',
      };
    }

    const win = await this.findPreferredChromeWindow();
    if (win) return this.attachNewTabToWindow(win, url);

    // Chrome may still be running with its only main window hidden (for
    // example after a launch that inherited a hidden startup state). The
    // window list cannot see it, so restore it first. Never spawn a second
    // browser while a recoverable instance exists.
    const recovery = await this.tryRecoverHiddenChrome();
    if (recovery.status === 'blocked') {
      return {
        success: false,
        url,
        strategy: 'ui-attach',
        verified: false,
        error: recovery.error,
      };
    }
    if (recovery.status === 'recovered') {
      const recoveredWindow = await this.findPreferredChromeWindow().catch(() => null);
      if (recoveredWindow) return this.attachNewTabToWindow(recoveredWindow, url);
      return {
        success: false,
        url,
        strategy: 'ui-attach',
        verified: false,
        error:
          'A hidden Chrome window was restored, but it did not appear in the window list. No new Chrome process was launched.',
      };
    }

    return this.launchUserChrome(url);
  }

  /** Open one tab in an existing visible Chrome window via Ctrl+T. */
  private async attachNewTabToWindow(win: WindowItem, url: string): Promise<OpenTabResult> {
    const focused = await this.apps.focusWindow(win.hwnd ?? win.title);
    if (!focused) {
      return {
        success: false,
        url,
        strategy: 'ui-attach',
        error: 'Chrome window exists but could not be focused.',
      };
    }
    const beforeTabCount = await this.getChromeTabCount(win.title);
    if (!(await this.input.sendHotkey('Ctrl+T'))) {
      return {
        success: false,
        url,
        strategy: 'ui-attach',
        verified: false,
        windowTitle: win.title,
        error:
          'Chrome could not acknowledge Ctrl+T. No new tab was confirmed and the command was not retried.',
      };
    }

    await this.sleep(250);
    const afterTabCount = await this.getChromeTabCount(win.title);
    const tabCountVerified = beforeTabCount !== null && afterTabCount === beforeTabCount + 1;
    if (beforeTabCount !== null && afterTabCount !== null && !tabCountVerified) {
      return {
        success: false,
        url,
        strategy: 'ui-attach',
        verified: false,
        verification: 'tab-count',
        windowTitle: win.title,
        error: `Ctrl+T was sent, but Chrome's tab count changed from ${beforeTabCount} to ${afterTabCount}, not exactly ${beforeTabCount + 1}. The command was not retried.`,
      };
    }

    if (url !== NEW_TAB_URL) {
      if (!(await this.input.typeText(url))) {
        return {
          success: false,
          url,
          strategy: 'ui-attach',
          verified: false,
          windowTitle: win.title,
          error:
            'Ctrl+T was sent, but the URL could not be entered. The tab may already be open; the command was not retried.',
        };
      }
      if (!(await this.input.sendHotkey('Enter'))) {
        return {
          success: false,
          url,
          strategy: 'ui-attach',
          verified: false,
          windowTitle: win.title,
          error:
            'The new-tab shortcut and URL entry were sent, but Enter failed. Check Chrome before retrying; the command was not retried.',
        };
      }
    }

    const navigationRequired = url !== NEW_TAB_URL;
    return {
      success: true,
      url,
      strategy: 'ui-attach',
      verified: tabCountVerified && !navigationRequired,
      verification: tabCountVerified ? 'tab-count' : 'input-acknowledged',
      windowTitle: win.title,
      message: tabCountVerified
        ? navigationRequired
          ? 'Exactly one new Chrome tab was observed and navigation keystrokes were acknowledged; page loading was not independently verified.'
          : 'Exactly one new tab was observed in the existing Chrome window.'
        : 'Chrome acknowledged the new-tab input, but UI Automation could not independently confirm the tab count. Do not retry automatically.',
    };
  }

  public async getChromeTabCount(windowTitle: string): Promise<number | null> {
    try {
      const elements = await this.input.findUIElements('', windowTitle);
      const count = elements.filter((element) => element.controlType === 'TabItem').length;
      return count > 0 ? count : null;
    } catch {
      return null;
    }
  }

  private async launchUserChrome(url: string): Promise<OpenTabResult> {
    const exe = await this.resolveChromeExe();
    if (!exe) {
      return { success: false, url, strategy: 'launch', error: 'Chrome executable not found.' };
    }

    // `--profile-directory` bypasses the "Who's using Chrome?" picker. Without
    // it, a bare launch only opens the picker when "Show on startup" is on, and
    // the launcher then waits forever for a browser window that never appears.
    const profile = await this.resolveChromeProfile().catch(() => null);
    const args = [...(profile ? [`--profile-directory=${profile}`] : []), '--new-window', url];

    try {
      this.spawnImpl(exe, args);
    } catch (err) {
      return { success: false, url, strategy: 'launch', error: (err as Error).message };
    }

    // Cold start can take well over 15 seconds on slower machines, and Chrome's
    // main window may appear without a title before the new-tab page loads.
    // Accept an untitled Chrome window while waiting, then confirm it reaches
    // the foreground before declaring success.
    const startedAt = this.now();
    const deadline = startedAt + 25000;
    let recoveryAttempted = false;
    while (this.now() < deadline) {
      await this.sleep(500);
      const win = await this.findPreferredChromeWindow(false);
      if (!win) {
        // A newly spawned Chrome may have handed off to an existing hidden
        // singleton (background mode, previous invisible launch). Try one
        // recovery after a short grace period; never keep waiting blindly and
        // never spawn a second process.
        if (!recoveryAttempted && this.now() - startedAt >= 6000) {
          recoveryAttempted = true;
          const recovery = await this.tryRecoverHiddenChrome();
          if (recovery.status === 'blocked') {
            return {
              success: false,
              url,
              strategy: 'launch',
              verified: false,
              error: recovery.error,
            };
          }
          if (recovery.status === 'recovered') {
            const recoveredWindow = await this.findPreferredChromeWindow().catch(() => null);
            if (recoveredWindow) {
              const attached = await this.attachNewTabToWindow(recoveredWindow, url);
              return {
                ...attached,
                strategy: 'ui-attach',
                message:
                  `Restored an existing hidden Chrome window instead of starting a second browser. ${attached.message ?? ''}`.trim(),
              };
            }
          }
        }
        continue;
      }
      const focused = await this.apps.focusWindow(win.hwnd);
      if (!focused) continue;
      // Give the new-tab page a moment to populate the title.
      let title = win.title.trim();
      for (let i = 0; i < 10 && !title; i++) {
        await this.sleep(500);
        const fresh = await this.apps.listRunningWindows().catch(() => [] as WindowItem[]);
        const updated = fresh.find((w) => w.hwnd === win.hwnd);
        title = (updated?.title ?? '').trim();
      }
      await this.sleep(350);
      const confirmed = await this.apps.listRunningWindows();
      if (
        !confirmed.some(
          (w) =>
            w.hwnd === win.hwnd &&
            w.pid === win.pid &&
            w.isVisible &&
            !w.isIconic &&
            w.processName.toLowerCase() === 'chrome',
        )
      )
        continue;
      return {
        success: true,
        url,
        strategy: 'launch',
        verified: true,
        windowTitle: title || win.title,
        message: 'Chrome was not running; launched it once in your last-used profile.',
      };
    }
    return {
      success: false,
      url,
      strategy: 'launch',
      verified: false,
      error:
        'Chrome was started, but no visible browser window appeared within 25 seconds. No second Chrome process was launched. If Chrome is showing its profile picker, choose a profile once or turn off "Show on startup", then retry.',
    };
  }

  /**
   * Ask the native bridge to restore a hidden Chrome main window.
   *
   * Returns `absent` when no recovery callback is wired (tests, non-Windows),
   * `blocked` when the native helper could not prove a unique safe target, and
   * `recovered` only when visibility and focus were verified.
   */
  private async tryRecoverHiddenChrome(): Promise<ChromeRecoveryResult> {
    if (!this.recoverHiddenChrome) return { status: 'absent' };
    try {
      return await this.recoverHiddenChrome();
    } catch {
      return {
        status: 'blocked',
        error: 'Chrome window recovery is unavailable; no duplicate launch was attempted.',
      };
    }
  }

  /**
   * Prefer the user's normal-profile Chrome over any debug-profile instance.
   *
   * Set `requireTitle` to false when waiting for a freshly launched Chrome:
   * its main window can appear before the new-tab page populates a title, and
   * rejecting empty-title windows would make cold start fail.
   */
  public async findPreferredChromeWindow(requireTitle = true): Promise<WindowItem | null> {
    const windows = await this.apps.listRunningWindows().catch(() => [] as WindowItem[]);
    const chromeWins = windows.filter(
      (w) =>
        w.processName.toLowerCase() === 'chrome' &&
        (w.isVisible || w.isIconic) &&
        !isChromeProfilePicker(w) &&
        (!requireTitle || w.title.trim().length > 0),
    );
    if (chromeWins.length === 0) return null;
    const debugPids = await this.getDebugProfilePids();
    return chromeWins.find((w) => !debugPids.has(w.pid)) ?? chromeWins[0] ?? null;
  }

  private async getDebugProfilePids(): Promise<Set<number>> {
    if (this.debugPidsCache && this.now() - this.debugPidsCache.at < 15000) {
      return this.debugPidsCache.pids;
    }
    const pids = new Set<number>();
    try {
      const res = await this.apps.runSystemCommand(
        "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -match '--user-data-dir' } | Select-Object -ExpandProperty ProcessId",
        { timeoutMs: 6000 },
      );
      if (res.ok) {
        for (const line of res.stdout.split(/\r?\n/)) {
          const n = Number(line.trim());
          if (Number.isFinite(n) && n > 0) pids.add(n);
        }
      }
    } catch {
      // If the query fails, treat all Chrome windows as user windows.
    }
    this.debugPidsCache = { at: this.now(), pids };
    return pids;
  }

  private async executeOnce(key: string, fn: () => Promise<OpenTabResult>): Promise<OpenTabResult> {
    const existing = this.inflight.get(key);
    if (existing) {
      const shared = await existing;
      return {
        ...shared,
        deduplicated: true,
        dedupNote:
          'An identical browser command was already in progress; its result was shared instead of opening another tab. Do NOT retry.',
      };
    }
    const cached = this.recent.get(key);
    if (cached && this.now() - cached.at < DEDUP_WINDOW_MS) {
      return {
        ...cached.result,
        deduplicated: true,
        dedupNote:
          'An identical browser command already completed moments ago; the duplicate was suppressed. Do NOT retry.',
      };
    }

    const promise = fn();
    this.inflight.set(key, promise);
    try {
      const result = await promise;
      this.recent.set(key, { at: this.now(), result });
      if (this.recent.size > 100) {
        const cutoff = this.now() - 60000;
        for (const [k, v] of this.recent) {
          if (v.at < cutoff) this.recent.delete(k);
        }
      }
      return result;
    } finally {
      this.inflight.delete(key);
    }
  }
}

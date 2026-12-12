import type { WindowItem } from './types.js';
import type { NativeBridgeTransport } from './native-bridge.js';
import type { ChromeRecoveryResult } from './browser-gateway.js';
export type RenameRequest = { oldTitle: string; newTitle: string };
export type WindowTarget = { hwnd: number; pid: number; windowTitle: string };
export type RenameTarget = RenameRequest & WindowTarget;
export type SemanticReceipt = Record<string, unknown> & {
  success: boolean;
  verified: boolean;
  error?: string;
};
export type NativeRename = (target: RenameTarget, signal?: AbortSignal) => Promise<unknown>;
const fail = (error: string): SemanticReceipt => ({ success: false, verified: false, error });
const validText = (s: unknown, max = 512): s is string =>
  typeof s === 'string' &&
  s.length > 0 &&
  s.length <= max &&
  ![...s].some((c) => c.charCodeAt(0) < 32) &&
  s.trim() === s;
const chromeTitleSuffixes = [' - Google Docs - Google Chrome', ' - Google Chrome'];
const targetWindow = (w: WindowItem, title: string) =>
  w.title === title &&
  w.isVisible &&
  !w.isIconic &&
  Number.isSafeInteger(w.hwnd) &&
  w.hwnd > 0 &&
  Number.isSafeInteger(w.pid) &&
  w.pid > 0;
const record = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
export class SemanticDesktopController {
  constructor(
    private readonly windows: () => Promise<WindowItem[]>,
    private readonly rename: NativeRename,
    private readonly native?: NativeBridgeTransport,
    private readonly pointerSurface = <T>(run: () => Promise<T>) => run(),
  ) {}
  private async resolve(title: string, chromeOnly = false): Promise<WindowTarget | null> {
    const matches = (await this.windows()).filter(
      (w) =>
        targetWindow(w, title) &&
        (!chromeOnly || w.processName.toLowerCase().replace(/\.exe$/, '') === 'chrome'),
    );
    if (matches.length !== 1) return null;
    return { hwnd: matches[0]!.hwnd, pid: matches[0]!.pid, windowTitle: title };
  }
  async renameGoogleDoc(request: RenameRequest, signal?: AbortSignal): Promise<SemanticReceipt> {
    if (
      !validText(request.oldTitle) ||
      !validText(request.newTitle) ||
      request.oldTitle === request.newTitle
    )
      return fail('Supply distinct exact old and new document titles.');
    try {
      signal?.throwIfAborted();
      const matches = (await this.windows()).filter(
        (w) =>
          w.processName.toLowerCase().replace(/\.exe$/, '') === 'chrome' &&
          chromeTitleSuffixes.some((suffix) => targetWindow(w, request.oldTitle + suffix)),
      );
      const window = matches.length === 1 ? matches[0] : undefined;
      const target = window && { hwnd: window.hwnd, pid: window.pid, windowTitle: window.title };
      if (!target)
        return fail(
          'No unique visible Chrome window matches the exact Google Docs title. Inspect windows first. No mutation attempted.',
        );
      signal?.throwIfAborted();
      const observed = record(await this.rename({ ...request, ...target }, signal));
      if (
        observed.success !== true ||
        observed.verified !== true ||
        typeof observed.documentId !== 'string' ||
        !/^[\w-]{1,200}$/.test(observed.documentId) ||
        observed.oldTitle !== request.oldTitle ||
        observed.newTitle !== request.newTitle ||
        observed.windowTitle !==
          request.newTitle + target.windowTitle.slice(request.oldTitle.length)
      )
        return fail(
          typeof observed.error === 'string'
            ? observed.error
            : 'Rename was not independently verified. Do not retry with mouse or keyboard.',
        );
      return {
        success: true,
        verified: true,
        method: 'windows_uia',
        documentId: observed.documentId,
        oldTitle: request.oldTitle,
        newTitle: request.newTitle,
        windowTitle: observed.windowTitle,
      };
    } catch {
      return fail(
        'Semantic rename was not confirmed. Its outcome may be unknown; inspect the document before any further action.',
      );
    }
  }
  private async runBoundAction(
    action: string,
    args: string[],
    signal?: AbortSignal,
  ): Promise<string> {
    const native = this.native!;
    return this.pointerSurface(async () => {
      signal?.throwIfAborted();
      const interrupt = () => native.dispose();
      signal?.addEventListener('abort', interrupt, { once: true });
      try {
        const result = await native.request(action, args, 6500);
        signal?.throwIfAborted();
        return result;
      } catch (error) {
        if (!signal?.aborted && error instanceof Error && /timed out/i.test(error.message))
          interrupt();
        throw error;
      } finally {
        signal?.removeEventListener('abort', interrupt);
      }
    });
  }
  async setField(
    request: { windowTitle: string; controlName: string; oldValue: string; newValue: string },
    signal?: AbortSignal,
  ): Promise<SemanticReceipt> {
    if (
      !this.native ||
      !validText(request.windowTitle) ||
      !validText(request.controlName) ||
      typeof request.oldValue !== 'string' ||
      typeof request.newValue !== 'string' ||
      request.oldValue.length > 2048 ||
      request.newValue.length > 2048 ||
      request.oldValue === request.newValue
    )
      return fail('Supply an exact window title, control name and bounded old/new values.');
    try {
      signal?.throwIfAborted();
      const target = await this.resolve(request.windowTitle);
      if (!target) return fail('No unique exact visible window. No mutation attempted.');
      signal?.throwIfAborted();
      const result = record(
        JSON.parse(
          await this.runBoundAction(
            'uia-semantic-set',
            [
              String(target.hwnd),
              String(target.pid),
              encode(target.windowTitle),
              encode(request.controlName),
              encode(request.oldValue),
              encode(request.newValue),
            ],
            signal,
          ),
        ),
      );
      if (result.success !== true || result.verified !== true || result.value !== request.newValue)
        return fail(
          typeof result.error === 'string'
            ? result.error
            : 'Field value was not verified. Inspect before retrying.',
        );
      return {
        success: true,
        verified: true,
        method: 'windows_uia',
        scope: 'field_value_only',
        controlName: request.controlName,
        value: request.newValue,
        message: 'Field value read back. This does not prove an application saved or submitted it.',
      };
    } catch {
      return fail('Semantic field change was not confirmed. No blind retry.');
    }
  }
  async invoke(
    request: {
      windowTitle: string;
      controlName: string;
      expectedWindowTitle: string;
      expectedControlName: string;
    },
    signal?: AbortSignal,
  ): Promise<SemanticReceipt> {
    if (
      !this.native ||
      ![
        request.windowTitle,
        request.controlName,
        request.expectedWindowTitle,
        request.expectedControlName,
      ].every((s) => validText(s))
    )
      return fail('Supply exact target and observable postcondition.');
    try {
      signal?.throwIfAborted();
      const target = await this.resolve(request.windowTitle);
      if (!target) return fail('No unique exact visible window.');
      signal?.throwIfAborted();
      const result = record(
        JSON.parse(
          await this.runBoundAction(
            'uia-semantic-invoke',
            [
              String(target.hwnd),
              String(target.pid),
              encode(target.windowTitle),
              encode(request.controlName),
              encode(request.expectedWindowTitle),
              encode(request.expectedControlName),
            ],
            signal,
          ),
        ),
      );
      return result.success === true && result.verified === true
        ? {
            success: true,
            verified: true,
            method: 'windows_uia',
            scope: 'visible_control_postcondition',
            expectedControlName: request.expectedControlName,
          }
        : fail(typeof result.error === 'string' ? result.error : 'Invoke outcome unverified.');
    } catch {
      return fail('Semantic invocation not confirmed. Inspect before retrying.');
    }
  }
  async chromePagePointer(
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const { window_title: title, action, name, destination } = args;
    const native = this.native;
    if (
      !native ||
      (title !== undefined && !validText(title)) ||
      !['inspect', 'move', 'click', 'drag'].includes(String(action)) ||
      (action !== 'inspect' && !validText(name, 200)) ||
      (action === 'drag' && !validText(destination, 200))
    ) {
      return fail('Supply a pointer action and the spoken control labels.');
    }
    try {
      return await this.pointerSurface(async () => {
        signal?.throwIfAborted();
        const windows = (await this.windows()).filter(
          (w) =>
            targetWindow(w, w.title) &&
            w.processName.toLowerCase().replace(/\.exe$/, '') === 'chrome',
        );
        const matches =
          typeof title === 'string'
            ? windows.filter((w) =>
                [w.title, w.title.replace(/ - Google Chrome$/, '')].some(
                  (t) => t.toLowerCase() === title.toLowerCase(),
                ),
              )
            : windows.length === 1
              ? windows
              : windows.filter((w) => w.isForeground);
        if (matches.length !== 1)
          return fail('Cannot identify one Chrome window. Specify its visible page title.');
        const window = matches[0]!;
        const call = async (verb: string, token = '', source = '', end = '') => {
          signal?.throwIfAborted();
          const response = await native.request(
            'chrome-page-pointer',
            [
              String(window.hwnd),
              String(window.pid),
              encode(window.title),
              verb,
              token,
              encode(source),
              encode(end),
            ],
            10000,
          );
          return record(JSON.parse(response));
        };
        const inspected = await call('inspect');
        if (action === 'inspect' || inspected.success !== true) return inspected;
        if (
          typeof inspected.page_token !== 'string' ||
          !/^[A-F0-9]{64}$/.test(inspected.page_token) ||
          !Array.isArray(inspected.visibleNames)
        )
          return fail('Chrome did not supply a usable page identity.');
        const labels = inspected.visibleNames;
        const exact = (spoken: unknown) => {
          const matches = labels.filter(
            (label) =>
              typeof label === 'string' &&
              typeof spoken === 'string' &&
              label.toLowerCase() === spoken.toLowerCase(),
          );
          return matches.length === 1 ? (matches[0] as string) : undefined;
        };
        const source = exact(name);
        const end = action === 'drag' ? exact(destination) : '';
        if (!source || end === undefined)
          return fail('Missing or ambiguous page item. Inspect the visible labels.');
        return await call(String(action), inspected.page_token, source, end);
      });
    } catch {
      return fail(
        'Chrome pointer operation could not be confirmed. Inspect the page before retrying.',
      );
    }
  }
  async chromeProfilePicker(label = '', signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (!this.native || (label && !validText(label, 200)))
      return fail('Invalid Chrome profile label.');
    const picker = await this.resolve('Google Chrome', true);
    if (!picker) return fail('No unique visible Chrome profile picker.');
    signal?.throwIfAborted();
    return record(
      JSON.parse(
        await this.native.request(
          'chrome-profile-picker',
          [String(picker.hwnd), String(picker.pid), encode(label)],
          7000,
        ),
      ),
    );
  }
  async recoverHiddenChrome(): Promise<ChromeRecoveryResult> {
    if (!this.native) return { status: 'blocked', error: 'Native Chrome recovery is unavailable.' };
    const result = record(JSON.parse(await this.native.request('recover-hidden-chrome', [], 4000)));
    if (result.status === 'absent') return { status: 'absent' };
    if (
      result.status === 'recovered' &&
      typeof result.hwnd === 'number' &&
      typeof result.pid === 'number' &&
      typeof result.windowTitle === 'string'
    )
      return {
        status: 'recovered',
        hwnd: result.hwnd,
        pid: result.pid,
        windowTitle: result.windowTitle,
      };
    return {
      status: 'blocked',
      error: typeof result.error === 'string' ? result.error : 'Chrome recovery outcome unknown.',
    };
  }
  dispose() {
    this.native?.dispose();
  }
}
const encode = (s: string) => Buffer.from(s, 'utf8').toString('base64');
export function createSemanticDesktopController(
  windows: () => Promise<WindowItem[]>,
  native: NativeBridgeTransport,
  pointerSurface?: <T>(run: () => Promise<T>) => Promise<T>,
): SemanticDesktopController {
  return new SemanticDesktopController(
    windows,
    async (target, signal) => {
      signal?.throwIfAborted();
      return JSON.parse(
        await native.request(
          'uia-semantic-doc-rename',
          [
            String(target.hwnd),
            String(target.pid),
            encode(target.windowTitle),
            encode(target.oldTitle),
            encode(target.newTitle),
          ],
          8000,
        ),
      );
    },
    native,
    pointerSurface,
  );
}

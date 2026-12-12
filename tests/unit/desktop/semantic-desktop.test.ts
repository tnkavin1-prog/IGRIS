import { describe, it, expect, vi } from 'vitest';
import { SemanticDesktopController } from '../../../apps/desktop-hud/src/main/semantic-desktop.js';
const win = {
  hwnd: 123,
  pid: 42,
  title: 'Copy English - Google Docs - Google Chrome',
  processName: 'chrome',
  isVisible: true,
  isIconic: false,
};
const request = { oldTitle: 'Copy English', newTitle: 'English' };
const receipt = {
  success: true,
  verified: true,
  documentId: 'abc123',
  oldTitle: 'Copy English',
  newTitle: 'English',
  windowTitle: 'English - Google Docs - Google Chrome',
};
describe('semantic document rename (no mouse/keyboard fallback)', () => {
  it('selects only a unique exact document window, uses native accessibility, checks receipt', async () => {
    const list = vi.fn().mockResolvedValue([win]);
    const rename = vi.fn().mockResolvedValue(receipt);
    const engine = new SemanticDesktopController(list, rename);
    expect(await engine.renameGoogleDoc(request)).toMatchObject({
      success: true,
      verified: true,
      documentId: 'abc123',
    });
    expect(rename).toHaveBeenCalledExactlyOnceWith(
      { ...request, hwnd: 123, pid: 42, windowTitle: win.title },
      undefined,
    );
  });
  it('rejects wrong or ambiguous target before any mutation', async () => {
    const rename = vi.fn();
    for (const windows of [
      [{ ...win, title: 'English - Google Search - Google Chrome' }],
      [win, { ...win, hwnd: 456 }],
    ]) {
      const engine = new SemanticDesktopController(async () => windows, rename);
      expect(await engine.renameGoogleDoc(request)).toMatchObject({
        success: false,
        verified: false,
      });
    }
    expect(rename).not.toHaveBeenCalled();
  });
  it('does not report success for acknowledgement, wrong observed title or uncertain mutation', async () => {
    for (const observed of [
      { success: true, verified: false },
      { ...receipt, newTitle: 'Wrong' },
      { ...receipt, windowTitle: 'English - Google Search - Google Chrome' },
    ]) {
      const rename = vi.fn().mockResolvedValue(observed);
      const engine = new SemanticDesktopController(async () => [win], rename);
      expect(await engine.renameGoogleDoc(request)).toMatchObject({
        success: false,
        verified: false,
      });
      expect(rename).toHaveBeenCalledTimes(1);
    }
  });
  it('never retries on an ambiguous native timeout', async () => {
    const rename = vi.fn().mockRejectedValue(new Error('timeout'));
    const engine = new SemanticDesktopController(async () => [win], rename);
    expect(await engine.renameGoogleDoc(request)).toMatchObject({
      success: false,
      verified: false,
    });
    expect(rename).toHaveBeenCalledTimes(1);
  });
});

it('accepts the shorter Chrome caption while requiring the same document receipt', async () => {
  const rename = vi.fn().mockResolvedValue({ ...receipt, windowTitle: 'English - Google Chrome' });
  const engine = new SemanticDesktopController(
    async () => [{ ...win, title: 'Copy English - Google Chrome' }],
    rename,
  );
  expect(await engine.renameGoogleDoc(request)).toMatchObject({
    success: true,
    documentId: 'abc123',
  });
});

it('does not advertise or dispatch blind keyboard or pointer fallback in semantic sessions', async () => {
  const { SEMANTIC_LIVE_TOOLS, validateLiveTool } =
    await import('../../../apps/desktop-hud/src/main/live-tool-registry.js');
  const names = SEMANTIC_LIVE_TOOLS.map((tool) => tool.name);
  expect(names).toContain('semantic_rename_google_doc');
  expect(names).toContain('visual_goal');
  expect(
    validateLiveTool('visual_goal', { goal: 'Rename the document visibly' }, true),
  ).toMatchObject({ ok: true });
  for (const tool of [
    'computer_use_type',
    'computer_use_hotkey',
    'press_key',
    'computer_use_key_state',
    'computer_use_click',
  ]) {
    expect(names).not.toContain(tool);
    expect(validateLiveTool(tool, {}, true)).toMatchObject({
      ok: false,
      error: expect.stringContaining('no bound control'),
    });
  }
});

it('inspects the unique Chrome picker and passes its exact label to the native adapter', async () => {
  const native = {
    request: vi
      .fn()
      .mockResolvedValue(JSON.stringify({ success: true, visibleButtons: ['Kavin(MT)'] })),
    dispose: vi.fn(),
  };
  const engine = new SemanticDesktopController(
    async () => [{ ...win, title: 'Google Chrome' }],
    vi.fn(),
    native,
  );
  expect(await engine.chromeProfilePicker()).toMatchObject({ visibleButtons: ['Kavin(MT)'] });
  await engine.chromeProfilePicker('Kavin(MT)');
  expect(native.request).toHaveBeenLastCalledWith(
    'chrome-profile-picker',
    ['123', '42', Buffer.from('Kavin(MT)').toString('base64')],
    7000,
  );
  const ambiguous = new SemanticDesktopController(
    async () => [win, win].map((w) => ({ ...w, title: 'Google Chrome' })),
    vi.fn(),
    native,
  );
  expect(await ambiguous.chromeProfilePicker('Kavin(MT)')).toMatchObject({ success: false });
  expect(native.request).toHaveBeenCalledTimes(2);
});

describe('Chrome page pointer', () => {
  const token = 'A'.repeat(64);
  const inspection = {
    success: true,
    page_token: token,
    visibleNames: ['Copper', 'Marble', 'Basket'],
  };
  const command = {
    action: 'drag',
    window_title: 'Copy English - Google Docs',
    name: 'marble',
    destination: 'basket',
  };
  function setup(windows = [win], observed = inspection) {
    const native = {
      request: vi
        .fn()
        .mockResolvedValueOnce(JSON.stringify(observed))
        .mockResolvedValueOnce(JSON.stringify({ success: true, scope: 'pointer_delivery_only' })),
      dispose: vi.fn(),
    };
    return {
      native,
      controller: new SemanticDesktopController(async () => windows, vi.fn(), native),
    };
  }
  it('binds spoken labels to the freshly inspected document before dragging', async () => {
    const { controller, native } = setup();
    expect(await controller.chromePagePointer(command)).toMatchObject({
      scope: 'pointer_delivery_only',
    });
    const encode = (s: string) => Buffer.from(s).toString('base64');
    expect(native.request).toHaveBeenLastCalledWith(
      'chrome-page-pointer',
      ['123', '42', encode(win.title), 'drag', token, encode('Marble'), encode('Basket')],
      10000,
    );
  });
  it('ignores ambiguous labels, missing destinations and stale native identities', async () => {
    for (const observed of [
      { ...inspection, visibleNames: ['Marble', 'Basket', 'basket'] },
      { ...inspection, visibleNames: ['Marble'] },
      { ...inspection, page_token: '' },
    ]) {
      const { controller, native } = setup([win], observed);
      expect(await controller.chromePagePointer(command)).toMatchObject({ success: false });
      expect(native.request).toHaveBeenCalledTimes(1);
    }
  });
  it('never chooses between matching windows or acts after cancellation', async () => {
    const { controller, native } = setup([win, { ...win, hwnd: 1234 }]);
    expect(await controller.chromePagePointer(command)).toMatchObject({ success: false });
    expect(await controller.chromePagePointer(command, AbortSignal.abort())).toMatchObject({
      success: false,
    });
    expect(native.request).not.toHaveBeenCalled();
  });
});

it('stops the native bridge on cancellation and discards a late success', async () => {
  const abort = new AbortController();
  const native = {
    dispose: vi.fn(),
    request: vi.fn(async () => {
      abort.abort();
      return JSON.stringify({ success: true, verified: true, value: 'new' });
    }),
  };
  const desktop = new SemanticDesktopController(
    async () => [{ title: 'Fixture', hwnd: 42, pid: 7, isVisible: true, isIconic: false } as any],
    vi.fn(),
    native,
  );
  const result = await desktop.setField(
    { windowTitle: 'Fixture', controlName: 'Test', oldValue: 'before', newValue: 'new' },
    abort.signal,
  );
  expect(native.dispose).toHaveBeenCalledOnce();
  expect(result.success).toBe(false);
});

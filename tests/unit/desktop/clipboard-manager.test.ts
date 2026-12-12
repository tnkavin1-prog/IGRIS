import { describe, it, expect, beforeEach, vi } from 'vitest';
const native = vi.hoisted(() => ({
  readText: vi.fn(),
  writeText: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  clear: vi.fn(),
}));
vi.mock('electron', () => ({
  clipboard: native,
  ClipboardItem: class {
    constructor(public items: Record<string, string>) {}
  },
}));
import { ClipboardService } from '../../../apps/desktop-hud/src/main/clipboard-manager.js';

describe('ClipboardService', () => {
  let clipboard: ClipboardService;

  beforeEach(() => {
    clipboard = new ClipboardService({ mockMode: true });
  });

  it('waits for asynchronous native writes and never reports a rejected write as success', async () => {
    const real = new ClipboardService({ mockMode: false });
    native.writeText.mockRejectedValueOnce(new Error('clipboard busy'));
    expect(await real.writeText('fixture')).toBe(false);
    native.readText.mockResolvedValueOnce('actual text');
    expect(await real.readText()).toBe('actual text');
  });
  it('writes text and HTML atomically in a single native clipboard item', async () => {
    const real = new ClipboardService({ mockMode: false });
    native.write.mockResolvedValueOnce(undefined);
    expect(await real.writeContent('fixture', '<b>fixture</b>')).toBe(true);
    expect(native.write).toHaveBeenLastCalledWith([
      expect.objectContaining({
        items: { 'text/plain': 'fixture', 'text/html': '<b>fixture</b>' },
      }),
    ]);
  });
  it('initializes with empty text and html in mock mode', async () => {
    expect(clipboard.isMockMode).toBe(true);
    expect(await clipboard.readText()).toBe('');
    expect(await clipboard.readHtml()).toBe('');
    expect(await clipboard.hasText()).toBe(false);
  });

  it('writes and reads plain text correctly', async () => {
    const textListener = vi.fn();
    clipboard.on('text-changed', textListener);

    const ok = await clipboard.writeText('Hello from JARVIS Assistant!');
    expect(ok).toBe(true);
    expect(await clipboard.readText()).toBe('Hello from JARVIS Assistant!');
    expect(await clipboard.hasText()).toBe(true);
    expect(textListener).toHaveBeenCalledWith('Hello from JARVIS Assistant!');
  });

  it('writes and reads HTML markup correctly', async () => {
    const htmlListener = vi.fn();
    clipboard.on('html-changed', htmlListener);

    const markup = '<table><tr><td>Data Column</td></tr></table>';
    const ok = await clipboard.writeHtml(markup);
    expect(ok).toBe(true);
    expect(await clipboard.readHtml()).toBe(markup);
    expect(htmlListener).toHaveBeenCalledWith(markup);
  });

  it('clears clipboard content and emits cleared event', async () => {
    const clearListener = vi.fn();
    clipboard.on('cleared', clearListener);

    await clipboard.writeText('Temporary secret');
    await clipboard.writeHtml('<b>Temporary</b>');
    expect(await clipboard.hasText()).toBe(true);

    await clipboard.clear();
    expect(await clipboard.readText()).toBe('');
    expect(await clipboard.readHtml()).toBe('');
    expect(await clipboard.hasText()).toBe(false);
    expect(clearListener).toHaveBeenCalledTimes(1);
  });

  it('supports direct mock buffer manipulation for predictable testing', async () => {
    clipboard.setMockBuffer({
      text: 'Pre-seeded clipboard text',
      html: '<span>Pre-seeded HTML</span>',
    });

    expect(await clipboard.readText()).toBe('Pre-seeded clipboard text');
    expect(await clipboard.readHtml()).toBe('<span>Pre-seeded HTML</span>');
    expect(clipboard.getMockBuffer()).toEqual({
      text: 'Pre-seeded clipboard text',
      html: '<span>Pre-seeded HTML</span>',
    });
  });

  it('allows toggling mockMode dynamically', async () => {
    clipboard.setMockMode(false);
    expect(clipboard.isMockMode).toBe(false);

    clipboard.setMockMode(true);
    expect(clipboard.isMockMode).toBe(true);
  });
});

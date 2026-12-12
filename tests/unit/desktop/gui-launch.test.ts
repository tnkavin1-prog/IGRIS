import { describe, expect, it, vi } from 'vitest';
import type { spawn } from 'node:child_process';
import {
  buildGuiLaunchScript,
  quotePowerShellLiteral,
  quoteWindowsArgument,
  spawnGuiDetached,
} from '../../../apps/desktop-hud/src/main/gui-launch.js';

describe('GUI launch helper', () => {
  it('leaves simple arguments untouched', () => {
    expect(quoteWindowsArgument('--new-window')).toBe('--new-window');
    expect(quoteWindowsArgument('chrome://newtab/')).toBe('chrome://newtab/');
  });

  it('quotes spaces, embedded quotes and trailing backslashes', () => {
    expect(quoteWindowsArgument('C:\\Program Files\\Google Chrome')).toBe(
      '"C:\\Program Files\\Google Chrome"',
    );
    expect(quoteWindowsArgument('a"b')).toBe('"a\\"b"');
    expect(quoteWindowsArgument('trail\\')).toBe('trail\\');
    expect(quoteWindowsArgument('trail dir\\')).toBe('"trail dir\\\\"');
    expect(quoteWindowsArgument('')).toBe('""');
  });

  it('escapes PowerShell single-quoted literals', () => {
    expect(quotePowerShellLiteral("C:\\O'Brien\\app.exe")).toBe("'C:\\O''Brien\\app.exe'");
  });

  it('builds a Start-Process script with an explicit working directory', () => {
    const script = buildGuiLaunchScript(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      ['--new-window', 'chrome://newtab/'],
    );

    expect(script).toContain(
      "Start-Process -FilePath 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'",
    );
    expect(script).toContain("-ArgumentList '--new-window chrome://newtab/'");
    expect(script).toContain("-WorkingDirectory 'C:\\Program Files\\Google\\Chrome\\Application'");
    // An explicit normal show state is required: Start-Process otherwise
    // inherits the helper PowerShell's hidden startup state (SW_HIDE).
    expect(script).toContain('-WindowStyle Normal');
  });

  it('honours an explicit working directory and omits the argument list when empty', () => {
    const script = buildGuiLaunchScript('C:\\Apps\\tool.exe', [], 'E:\\Work');
    expect(script).toContain("-WorkingDirectory 'E:\\Work'");
    expect(script).not.toContain('-ArgumentList');
  });

  it.runIf(process.platform === 'win32')(
    'launches through PowerShell with an encoded script and no inherited console window',
    () => {
      const spawnImpl = vi.fn(() => ({ on: vi.fn(), unref: vi.fn() }));

      spawnGuiDetached(
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        ['--new-window', 'chrome://newtab/'],
        { spawnImpl: spawnImpl as unknown as typeof spawn },
      );

      expect(spawnImpl).toHaveBeenCalledTimes(1);
      const call = spawnImpl.mock.calls[0] as unknown as [
        string,
        string[],
        Record<string, unknown>,
      ];
      expect(call[0]).toBe('powershell.exe');
      expect(call[2]).toMatchObject({ detached: false, windowsHide: true });
      const encodedIndex = call[1].indexOf('-EncodedCommand');
      expect(encodedIndex).toBeGreaterThanOrEqual(0);
      const decoded = Buffer.from(call[1][encodedIndex + 1]!, 'base64').toString('utf16le');
      expect(decoded).toContain('Start-Process');
      expect(decoded).toContain(
        "Start-Process -FilePath 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'",
      );
      expect(decoded).toContain('-ArgumentList');
    },
  );
});

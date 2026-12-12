/**
 * Launch a GUI application with a clean, visible startup state.
 *
 * Windows gives every child process the `STARTUPINFO` of its parent. When the
 * HUD itself was started from a hidden console (scheduled task, background
 * service, an agent shell, or any launcher that passed `SW_HIDE`), a direct
 * `CreateProcess`/Node `spawn` hands that hidden show state to the application:
 * Chrome starts, creates its top-level window, and the window is never shown.
 * The process looks alive, `ListWindows` cannot see it, and a later manual
 * launch hands off to the same invisible singleton — which is exactly the
 * "Chrome opens and immediately disappears" failure.
 *
 * `Start-Process` goes through the shell with an explicit normal window style
 * and working directory, so the application gets a fresh, visible top-level
 * window regardless of how the HUD was started. The script is passed with
 * `-EncodedCommand` so no quoting or escaping can be corrupted on the way.
 */

import { spawn } from 'node:child_process';
import { win32 } from 'node:path';
import { logger } from './errors.js';

export interface GuiLaunchOptions {
  /** Working directory for the new process. Defaults to the executable's folder. */
  workingDirectory?: string;
  /** Injection point for tests. */
  spawnImpl?: typeof spawn;
}

/**
 * Quote one argument using the Windows CommandLineToArgvW rules so the target
 * receives exactly the same argv the caller intended.
 */
export function quoteWindowsArgument(value: string): string {
  if (value.length > 0 && !/[\s"]/.test(value)) return value;

  let quoted = '';
  let backslashes = 0;
  for (const char of value) {
    if (char === '\\') {
      backslashes += 1;
      continue;
    }
    if (char === '"') {
      quoted += '\\'.repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
      continue;
    }
    quoted += '\\'.repeat(backslashes) + char;
    backslashes = 0;
  }
  quoted += '\\'.repeat(backslashes * 2);
  return `"${quoted}"`;
}

/** Quote a value as a PowerShell single-quoted literal. */
export function quotePowerShellLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Build the PowerShell script that asks the shell to start the application. */
export function buildGuiLaunchScript(
  executable: string,
  args: string[] = [],
  workingDirectory?: string,
): string {
  const directory =
    workingDirectory ?? (win32.isAbsolute(executable) ? win32.dirname(executable) : undefined);
  const argumentLine = args.map(quoteWindowsArgument).join(' ');
  const argumentList = argumentLine ? ` -ArgumentList ${quotePowerShellLiteral(argumentLine)}` : '';
  const workingDirectoryArg = directory
    ? ` -WorkingDirectory ${quotePowerShellLiteral(directory)}`
    : '';
  return [
    "$ErrorActionPreference = 'Stop'",
    `Start-Process -FilePath ${quotePowerShellLiteral(executable)}${argumentList}${workingDirectoryArg} -WindowStyle Normal`,
  ].join('; ');
}

/**
 * Start a GUI process detached from the HUD. The call returns after launching
 * PowerShell; callers verify the real window themselves and must never report
 * success from the spawn alone.
 */
export function spawnGuiDetached(
  executable: string,
  args: string[] = [],
  options: GuiLaunchOptions = {},
): void {
  const spawnImpl = options.spawnImpl ?? spawn;

  // Non-Windows keeps the plain spawn; the hidden-inheritance problem is
  // specific to the Win32 STARTUPINFO contract.
  if (process.platform !== 'win32') {
    const child = spawnImpl(executable, args, { detached: true, stdio: 'ignore' });
    child.unref();
    return;
  }

  const script = buildGuiLaunchScript(executable, args, options.workingDirectory);
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  // The helper must NOT be spawned detached. On Windows, DETACHED_PROCESS
  // produces a windowless GUI even when Start-Process asks for a normal
  // window: verified with Chrome, where detached helper launches created no
  // top-level window while the identical attached helper created a visible
  // one. `unref()` alone lets the HUD exit without waiting for the helper.
  const child = spawnImpl(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { detached: false, stdio: 'ignore', windowsHide: true },
  );
  child.on('error', (err) => {
    logger.warn('GUI launch helper failed to start', { executable, error: err.message });
  });
  child.unref();
}

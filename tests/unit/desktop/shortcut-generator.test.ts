import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

describe('Desktop Shortcut Generator Script', () => {
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url)).replace(/[\\/]$/, '');
  const scriptPath = join(repoRoot, 'scripts', 'create-desktop-shortcut.ps1');

  it('exists in the checkout scripts directory', () => {
    expect(existsSync(scriptPath)).toBe(true);
  });

  it('contains expected configuration for Gematron Assistant with Ctrl+Alt+J', () => {
    const content = readFileSync(scriptPath, 'utf8');
    expect(content).toContain('Gematron Assistant.lnk');
    expect(content).toContain('start-gemini-hud.bat');
    expect(content).toContain('Ctrl+Alt+J');
    expect(content).toContain('WScript.Shell');
    expect(content).toContain('IconLocation');
  });

  it('generates a valid .lnk file when executed on Windows', { timeout: 30_000 }, () => {
    if (process.platform !== 'win32') return;

    const testDir = mkdtempSync(join(tmpdir(), 'gemetron-shortcut-test-'));
    const targetLnk = join(testDir, 'Gematron Assistant.lnk');

    try {
      // Use a single real PowerShell/COM session: two cold PowerShell starts
      // exceed the unit-test deadline on slower Windows machines.
      const inspectOutput = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          "$ErrorActionPreference = 'Stop'; " +
            '& $env:IGRIS_SHORTCUT_TEST_SCRIPT -Destination $env:IGRIS_SHORTCUT_TEST_DEST 6>$null | Out-Null; ' +
            '$w = New-Object -ComObject WScript.Shell; ' +
            '$s = $null; try { ' +
            "$s = $w.CreateShortcut((Join-Path $env:IGRIS_SHORTCUT_TEST_DEST 'Gematron Assistant.lnk')); " +
            '[PSCustomObject]@{ Target = $s.TargetPath; Hotkey = $s.Hotkey; WorkingDir = $s.WorkingDirectory; Icon = $s.IconLocation } | ConvertTo-Json -Compress ' +
            '} finally { if ($null -ne $s) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($s) }; [void][Runtime.InteropServices.Marshal]::ReleaseComObject($w) }',
        ],
        {
          encoding: 'utf8',
          timeout: 20_000,
          env: {
            ...process.env,
            IGRIS_SHORTCUT_TEST_SCRIPT: scriptPath,
            IGRIS_SHORTCUT_TEST_DEST: testDir,
          },
        },
      );

      expect(existsSync(targetLnk)).toBe(true);
      expect(existsSync(join(repoRoot, 'assets', 'icons', 'jarvis.ico'))).toBe(true);

      const props = JSON.parse(inspectOutput);
      expect(props.Target).toContain('start-gemini-hud.bat');
      expect(props.Hotkey).toBe('Alt+Ctrl+J');
      expect(props.WorkingDir).toBe(repoRoot);
      expect(props.Icon).toContain('jarvis.ico');
    } finally {
      try {
        rmSync(testDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });
});

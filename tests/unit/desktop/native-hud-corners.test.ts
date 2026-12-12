import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HUD_CORNER_RADIUS } from '../../../apps/desktop-hud/src/main/glass-geometry.js';

const windowSource = readFileSync(resolve('apps/desktop-hud/src/main/window.ts'), 'utf8');
const glassSource = readFileSync(resolve('apps/desktop-hud/src/main/native-glass.ts'), 'utf8');
const css = readFileSync(resolve('apps/desktop-hud/src/renderer/styles/obsidian.css'), 'utf8');

describe('Native HUD glass and drag contract', () => {
  it('uses an in-process native composition target with no rectangular accent backdrop or capture loop', () => {
    expect(glassSource).toContain('load_assembly_and_get_function_pointer');
    expect(glassSource).not.toContain('SetWindowCompositionAttribute');
    expect(glassSource).not.toContain('desktopCapturer');
    expect(windowSource).not.toContain('installLiveGlass');
    expect(windowSource).not.toContain('wallpaper-frost');
    expect(windowSource).toMatch(/transparent:\s*true/);
  });
  it('does not reapply composition on every movement tick', () => {
    const tick = windowSource.slice(
      windowSource.indexOf('function tickGesture()'),
      windowSource.indexOf('function endGesture()'),
    );
    expect(tick).not.toContain('applyGlass(win, currentDisplayMode)');
    expect(css).toMatch(/\.obsidian-shell \.ob-header\s*\{[^}]*-webkit-app-region:\s*drag/);
    expect(css).toContain('-webkit-app-region: no-drag');
  });
  it('keeps CSS clipping and native geometry at the same radius without screenshot substitutes', () => {
    expect(HUD_CORNER_RADIUS).toBe(40);
    expect(css).toMatch(/--ob-window-radius:\s*40px/);
    expect(css).toContain('clip-path: inset(0 round var(--ob-window-radius))');
    expect(css).toContain('var(--ob-frost-density');
    expect(css).not.toContain('--ob-live-glass-image');
  });
});

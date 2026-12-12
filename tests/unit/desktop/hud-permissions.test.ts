import { describe, it, expect } from 'vitest';
import { allowHudPermission } from '../../../apps/desktop-hud/src/main/hud-permissions.js';
const trusted = 'file:///E:/IGRIS/apps/desktop-hud/dist/index.html';
describe('native HUD permissions', () => {
  it('allows trusted main frame microphone only', () => {
    expect(
      allowHudPermission(true, trusted, trusted, 'media', {
        isMainFrame: true,
        mediaTypes: ['audio'],
      }),
    ).toBe(true);
    expect(
      allowHudPermission(true, trusted, trusted, 'media', {
        isMainFrame: true,
        mediaType: 'audio',
      }),
    ).toBe(true);
  });
  it('denies foreign windows, frames, remote pages and video', () => {
    expect(
      allowHudPermission(false, trusted, trusted, 'media', {
        isMainFrame: true,
        mediaType: 'audio',
      }),
    ).toBe(false);
    expect(
      allowHudPermission(true, trusted, trusted, 'media', {
        isMainFrame: false,
        mediaType: 'audio',
      }),
    ).toBe(false);
    expect(
      allowHudPermission(true, trusted, 'https://example.org', 'media', {
        isMainFrame: true,
        mediaType: 'audio',
      }),
    ).toBe(false);
    expect(
      allowHudPermission(true, trusted, trusted, 'media', {
        isMainFrame: true,
        mediaTypes: ['audio', 'video'],
      }),
    ).toBe(false);
    expect(allowHudPermission(true, trusted, trusted, 'media', { isMainFrame: true })).toBe(false);
    expect(
      allowHudPermission(true, trusted, trusted, 'display-capture', { isMainFrame: true }),
    ).toBe(false);
  });
});

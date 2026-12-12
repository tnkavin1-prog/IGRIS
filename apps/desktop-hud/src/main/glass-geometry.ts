// Shared DIP geometry for the native window region that clips the live blur.
// The radii must match the CSS surfaces (obsidian.css / hud.css).

/** `.obsidian-shell` --ob-window-radius. */
export const HUD_CORNER_RADIUS = 40;

/** `.compact-gemini-box` border radius. */
export const CONSOLE_CORNER_RADIUS = 20;

/**
 * Windows build that ships the live composition accent used by the glass.
 * Older systems stay on the transparent window without the system blur.
 */
export const MIN_NATIVE_GLASS_BUILD = 22621;

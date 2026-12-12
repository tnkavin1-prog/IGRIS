# Progress — Obsidian Glass Integration

Status: COMPLETE for the desktop integration. Live-provider scenarios remain
unverified because no real Gemini API key is present on this machine.

## Completed milestones

- [x] Phase 0 audit (`architecture-audit.md`)
- [x] Feature registry (`feature-registry.md`)
- [x] Implementation plan (`implementation-plan.md`)
- [x] M1 design CSS port
- [x] M2 safe content pipeline + tests
- [x] M3 ObsidianHUD component
- [x] M4 App/preload/main bridge wiring
- [x] M5 diagnostics + stores
- [x] M6 window integration
- [x] M7 verification evidence

## Final regression fixes (2026-12-09)

1. **Native drag** — the header uses the engine's proven `useWindowDrag` hook
   (`window.hudWindow.beginGesture({ kind: 'move' })`). The invalid
   `cursor: -webkit-app-region: drag;` rule was removed; the cursor is `grab`.
2. **Native resize** — `.ob-rz` is now a fixed, full-window layer
   (`position: fixed; inset: 0`) so its eight handles have a real hit area.
   Handles call `beginGesture({ kind: 'resize', edge })` and use pointer capture.
   `FULL_LIMITS` is 360x420 … 1200x1100 (visible card), and `fullSize` is
   persisted so a user-resized panel reopens at the same size.
3. **Card-only surface** — `html`, `body`, `#root`, and `.obsidian-shell` are
   transparent; the shell only provides a 16 px inset. Only `.ob-win` paints,
   with its rounded outline and a soft shadow. The old full-window background,
   black ring, `min-width/min-height`, and overflowing media-query width were
   removed.
4. **Inline SVG rendering** — SVG is detected in `svg`/`xml`/`html` fences, with
   no language tag, and raw in prose. The sanitizer allowlist is now
   case-normalized, so `viewBox`, `linearGradient`, `preserveAspectRatio`,
   gradient stops, filters, and markers survive. XML declarations are stripped
   before inline insertion. CRLF fences, optional spaces after the language
   token, and unclosed/streaming fences are handled.
5. **Streaming fidelity** — `mergeStreamedText` appends verbatim inside an open
   code fence and never injects a space before whitespace, backticks, or
   punctuation. This prevents split fences/tokens from being corrupted.
6. **Artifact actions** — inline `onclick` handlers were replaced with a
   delegated React handler (`data-ob-act`) because a quoted XML declaration
   terminated the download button's attribute and leaked JavaScript as its
   label. COPY, `</> CODE`, and download all work; download uses a native
   Electron save dialog (`artifact:save` IPC) for SVG, Markdown, and JSON.
7. **Capture-screen crash** — `validatePayloadSize` crashed on optional
   `undefined` IPC arguments (`JSON.stringify(undefined).length`). It now treats
   them as size 0, so `computer:capture-screen` works again.

## Verification snapshot

- `npm run typecheck` — all projects clean.
- `npm test` — 832 passed, 4 skipped (75 files passed, 1 file skipped).
- `npm run build:desktop` — succeeds (≈0.2 s).
- Live app launch — renderer paint confirmed, no renderer JS errors.
- Real mouse drag — window moved from (556,72) to (592,100).
- Real mouse resize — window grew from 432x632 to 496x680.
- Transparency — screenshot with omitted background: extreme corners have
  alpha ≤ 2; the only non-zero gutter pixels are the card's soft shadow.
- SVG artifact — `viewBox`, gradient, and text paint inline; COPY wrote a
  542-byte serialized SVG to the clipboard; the download dialog saved a
  581-byte SVG containing `linearGradient` and `GEMATRON`.
- `computer:capture-screen` — returned a 1920x1080 JPEG after the IPC fix.

## Remaining unverified

- Live voice session, audio playback, and caption synchronization (no real
  Gemini API key on this machine).
- Model-generated SVG during a live stream (rendering pipeline is verified with
  fixtures; the live provider path is not).
- Browser/desktop automation executed from the Obsidian surface (engine paths
  exist and are tested separately, but not end-to-end from this UI).

## Resume instructions

1. Read `feature-registry.md` — it is the contract map.
2. The design lives in `renderer/styles/obsidian.css` and
   `renderer/ObsidianHUD.tsx`; content safety lives in `renderer/obsidian/`.
3. Window behaviour lives in `main/window.ts`, `main/display-mode.ts`,
   `main/window-state.ts`, and the gesture IPC in `main/hud-window-ipc.ts`.
4. Never introduce a second assistant engine or renderer REST calls.
5. Unsupported engine parameters stay disabled with honest notes.

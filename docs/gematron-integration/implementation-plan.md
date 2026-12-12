# Implementation Plan — Obsidian Glass × Existing Engine

Milestones are independently verifiable. Order matters.

## M1 — Design port (visual authority preserved)

- Add `styles/obsidian.css`: the supplied design, scoped to `.obsidian-shell`,
  keyframes renamed `ob-*`, resize handles renamed `.ob-rz`, no JS.
- Add fonts to `index.html` (Playfair Display, Outfit, JetBrains Mono) within CSP.
- Acceptance: renderer builds; design renders at 860×850 surface; no style
  leakage into console/advanced modes.

## M2 — Safe content pipeline

- `obsidian/svg-sanitize.ts`: DOMParser allowlist sanitizer, node/size limits,
  external-reference and script stripping.
- `obsidian/markdown.ts`: block parser (fenced code, inline SVG), escaped
  formatting, http(s)-only links, returns typed blocks (no raw model HTML).
- Tests: adversarial SVG fixtures, markdown escaping.

## M3 — ObsidianHUD component

- All views: chat (voice deck, chat, quickbar, composer), ops, skills, tasks,
  history, settings modal, tray orb, toasts.
- Chat renders real `conversation`; merge already handled in App; live captions
  are the engine-provided user/assistant transcripts.
- SVG artifact cards: inline render, revision index, copy, download, source,
  failed-placeholder on sanitizer rejection.
- Optimistic “thinking” typing indicator only while status is thinking.

## M4 — Engine bridge wiring in App

- Full mode renders `ObsidianHUD` instead of `EmberHUD`.
- Handlers: update settings partial, save key, test key, test voice, image send,
  screen summarize, export markdown, hardware metrics pass-through.
- New main IPC: `gemini:test-api-key` (main-process REST auth check; never logs key).
- Preload: `gemini.testApiKey`.

## M5 — Diagnostics and stores

- Real CPU/RAM polling via `telemetry:get-hardware-metrics` (2.5 s), real
  status/model/messages/uptime/last-latency; “—” when unavailable.
- Renderer stores: prefs, sessions archive, personal tasks (namespaced keys).
- Data export excludes secrets; wipe is confirmed and namespaced.

## M6 — Native window integration

- Full preset 896×886 window (860×850 surface) with container queries.
- Allow resize gesture in `full` mode; persist `fullSize` in window state.
- Header drag via `-webkit-app-region`; buttons no-drag; pin/minimize/close real.

## M7 — Verification

- `npm run typecheck`, `npm test` (new unit suites), `npm run build:desktop`,
  launch smoke test, runtime inspection of renderer logs.
- Record evidence in `verification-report.md`; update `progress.md`.

## Rollback

- All changes are additive except: App full-mode branch, window preset/state,
  preload/main test-key IPC, index.html CSS link.
- `git checkout -- apps/desktop-hud/src/renderer/App.tsx ...` restores previous
  surface; new files can be deleted without touching engine modules.

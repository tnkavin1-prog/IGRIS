# Gematron Obsidian Glass — Repository Architecture Audit

Date: 2026-12-09
Repository revision inspected: working tree at `E:\IGRIS` (clone of `tnkavin1-prog/IGRIS`)

This audit is based on real source inspection (main process, preload, renderer, build
scripts) — not README assumptions.

## Runtime architecture (as found)

```
apps/desktop-hud
├── src/main       Electron main process (CJS bundle → dist/main.cjs)
│   ├── index.ts               App bootstrap, IPC registration, service wiring
│   ├── gemini-live.ts         Gemini Live native-audio session, tools, vision, workflow
│   ├── window.ts              Frameless transparent window, display modes, gestures
│   ├── preload.ts             contextBridge API exposed as window.geminiHUD
│   └── …                      CDP, native input, OCR, hardware monitor, skills, memory
├── src/renderer   React renderer (esbuild ESM bundle → dist/renderer.js)
│   ├── App.tsx                Central state + IPC subscriptions + mode routing
│   ├── EmberHUD.tsx           Current "full" surface
│   ├── CompactHUD.tsx         "console" surface
│   ├── AdvancedConsole.tsx    HTML surface in dist/advanced-console.html
│   └── styles/*.css           hud.css, ember.css, hud-polish.css, blackboard.css
└── scripts/build.mjs          Bundles main/preload/renderer, copies HTML+styles
```

Bridge: `contextBridge.exposeInMainWorld('geminiHUD', api)` with namespaces
`windowControl`, `cdp`, `gemini`, `computer`, `apps`, `workflow`, `telemetry`,
`memory`, `session`, `clipboard`, `tray`. A second bridge `window.hudWindow`
handles native drag/resize gestures and visibility events.

## Capability audit

| Component                | Existing implementation                                                                              | Current capability                                                  | Integration requirement                                                                    | Risk                                   | Relevant source files                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------- | ------------------------------------------------------------- |
| AI orchestration         | Gemini Live service in main process                                                                  | Fully implemented                                                   | Reuse; no new engine                                                                       | Low                                    | `src/main/gemini-live.ts`                                     |
| Voice engine             | Gemini 3.8 Live native audio over WSS; AudioWorklet capture @16 kHz; 24 kHz playback                 | Fully implemented                                                   | Map hero orb/orb/stop to connect/disconnect/interrupt                                      | Medium (audio policy, autoplay unlock) | `gemini-live.ts`, `audio-controller.ts`, `capture-worklet.ts` |
| Live captions            | `gemini:conversation-message` events with streaming fragments; App merges fragments                  | Fully implemented but consumed only by existing HUDs                | Render in new chat surface, merge partials                                                 | Low                                    | `App.tsx`, `gemini-live.ts`                                   |
| Voice interruption       | `gemini:interrupted`, playback flush, workflow pause on barge-in                                     | Fully implemented                                                   | Wire stop button + Esc + orb toggle                                                        | Low                                    | `App.tsx`, `audio-controller.ts`                              |
| Model registry           | `packages/shared/src/models.ts` (`gemini-3.8-live`, extended-thinking)                               | Fully implemented                                                   | Render real menu; switching applies next session                                           | Low                                    | `packages/shared/src/models.ts`, `gemini-live.ts`             |
| Model providers          | Live engine only (agent + fallback `gemini-2.5-flash` via env)                                       | Implemented                                                         | No multi-provider UI; do not fake "ask all models"                                         | Medium (honesty)                       | `gemini-live.ts`, `model-provider.ts`                         |
| Settings                 | `HUDSettings` persisted by main (`gemini:get-settings` / `update-settings`)                          | Partially implemented (key, model, voice, autoApprove, wake, sound) | Bind real fields; disable unsupported (temperature, maxTokens, pitch, rate, system prompt) | Medium                                 | `types.ts`, `gemini-live.ts`, `preload.ts`                    |
| API key storage          | Encrypted file `gemini-api-key.enc` in Electron userData; key returned to renderer by `get-settings` | Implemented but renderer exposure is a weakness                     | Never display/export the key; mask in settings UI                                          | High (security)                        | `gemini-live.ts`, `index.ts`                                  |
| TTS                      | Native audio model voice only; no system TTS                                                         | Not applicable to native audio                                      | Disable TTS/rate/pitch with explicit note                                                  | Low                                    | `models.ts` (`VOICES`)                                        |
| Wake word                | Local wake-word helper, `wakeWordEnabled` setting                                                    | Fully implemented                                                   | Bind toggle + phrase is fixed; state it                                                    | Medium                                 | `wake-word.ts`, `App.tsx`                                     |
| Screen vision            | `computer:capture-screen` → JPEG → `gemini:send-frame`                                               | Fully implemented                                                   | Wire screen summary + attach + vision gate                                                 | Medium (privacy)                       | `preload.ts`, `App.tsx`, `gemini-live.ts`                     |
| Browser automation       | CDP client + workflow engine with approvals                                                          | Fully implemented                                                   | Preserve; surface status only                                                              | Low                                    | `cdp-client.ts`, `agentic-workflow.ts`                        |
| Desktop automation       | Native input, window manager, command policy                                                         | Fully implemented                                                   | Preserve; approvals bound to autoApprove                                                   | Low                                    | `native-input.ts`, `app-manager.ts`, `command-policy.ts`      |
| Workflow approvals       | `workflow:onNeedsApproval`, risk tiers, autoApprove                                                  | Fully implemented                                                   | Map Ask First pill/toggle to `autoApprove` (inverted)                                      | Medium                                 | `agentic-workflow.ts`, `App.tsx`                              |
| Artifacts / SVG          | Model can emit SVG text; blackboard lessons render SVG in CompactHUD; no sanitizer for chat SVG      | Partially implemented                                               | Add validated SVG artifact extraction + strict sanitizer + download/copy/code              | High (XSS)                             | `VisualBlackboard.tsx`, new `obsidian/svg-sanitize.ts`        |
| Conversation persistence | In-memory conversation; `session:export` writes notes; audit records persisted                       | Implemented but disconnected from UI history                        | Renderer session archive (localStorage) + export; honesty on context restore               | Medium                                 | `App.tsx`, `audit-exporter.ts`, `session-export` handler      |
| Tasks                    | Agentic workflow tasks exist; personal todos absent                                                  | Missing (personal todos)                                            | Renderer persistence for personal directives; keep workflow tasks separate                 | Low                                    | new `obsidian/store.ts`                                       |
| Diagnostics              | `telemetry:get-hardware-metrics` (real CPU/RAM/GPU)                                                  | Fully implemented                                                   | Poll real values; replace fake CPU ticker                                                  | Low                                    | `hardware-monitor.ts`, `preload.ts`                           |
| Window controls          | Frameless transparent window; pin/minimize/close/display modes; native gestures                      | Fully implemented, but resize only allowed in console mode          | Allow resize in full mode, persist full size; map header/buttons                           | Medium                                 | `window.ts`, `display-mode.ts`, `window-state.ts`             |
| Drag                     | CSS `-webkit-app-region: drag` used by Ember; native move gestures also exist                        | Fully implemented                                                   | Use app-region on header; no duplicate drag systems                                        | Low                                    | `hud.css`, `window.ts`                                        |
| Build/packaging          | esbuild bundles + asset copy; electron-builder                                                       | Fully implemented                                                   | Add new CSS link and renderer files; no stack change                                       | Low                                    | `apps/desktop-hud/scripts/build.mjs`                          |
| Tests                    | Vitest unit/integration, Playwright E2E                                                              | Fully implemented                                                   | Add sanitizer/markdown unit tests                                                          | Low                                    | `vitest.config.ts`, `tests/unit`                              |
| Tray                     | Tray manager with summon/radar/mute                                                                  | Fully implemented                                                   | Preserve; tray orb maps to display mode                                                    | Low                                    | `tray-manager.ts`, `window.ts`                                |

## Execution paths traced

- Text send: renderer `gemini.sendText` → `ipcMain 'gemini:send-text'` → `GeminiLiveService.sendText` → Live WSS.
- Voice: renderer start → `gemini:connect` → session setup → status `listening` → AudioWorklet PCM chunks → `gemini:send-audio-chunk`.
- Reply streaming: Live server → `conversation-message` / `audio-chunk` IPC → App merges fragments → HUD renders; AudioController plays PCM.
- Screen vision: `computer:capture-screen` (GDI/screenshot) → base64 → `gemini:send-frame` → Live video frames.
- Automation: `workflow:create-task` → planner → executor (CDP/native) → `workflow:task-updated` events → approval gate.

## Key conclusions

1. The engine is complete and authoritative. The work is a presentation-layer
   replacement plus a thin typed adapter — no new assistant core.
2. The supplied HTML is a standalone demo (direct REST calls, browser STT/TTS,
   localStorage, simulated CPU). Its JavaScript must not ship; only its design.
3. Real gaps to close: sanitized SVG artifacts in chat, session archive UI,
   personal todos, realistic diagnostics, full-mode window resize persistence,
   renderer API-key masking.
4. Unsupported-by-engine controls (temperature, max tokens, pitch, rate,
   system prompt, TTS) must be visibly disabled with accurate explanations,
   never fake.

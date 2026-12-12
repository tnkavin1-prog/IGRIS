# Verification Report — Obsidian Glass Integration

Date: 2026-12-09
Repository: `E:\IGRIS` (clone of `tnkavin1-prog/IGRIS`)

## Summary

- ✅ All typechecks pass (`npm run typecheck`).
- ✅ Full unit suite passes: **832 passed, 4 skipped** across 76 files.
- ✅ Desktop build succeeds (`npm run build:desktop`, ≈0.2 s).
- ✅ App launches, window paints, control server is active, renderer log has no
  JavaScript errors.
- ✅ Real OS-level drag and resize verified with synthetic mouse input.
- ✅ Card-only transparency verified from a screenshot with alpha.
- ✅ Inline SVG artifact rendering, COPY, source toggle, and native save dialog
  verified with a rendered fixture.
- ⚠️ Live-provider scenarios are not verified: no real Gemini API key is
  available on this machine (only the local bridge gate secret exists).

## Reported regressions

| Report                            | Root cause                                                                                                                                                                                     | Fix                                                                                                                                                 | Evidence                                                                                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Window cannot move                | Invalid CSS `cursor: -webkit-app-region: drag;`; no actual drag gesture was wired                                                                                                              | Header uses `useWindowDrag` → `hudWindow.beginGesture({kind:'move'})` with pointer capture                                                          | Mouse drag moved the real window (556,72) → (592,100)                                                                                                        |
| Window cannot resize              | `.ob-rz` had no `inset`, so handles resolved against a zero-size box; full mode used the non-resizable console path                                                                            | Fixed full-window resize layer; eight handles call `beginGesture({kind:'resize', edge})`; full mode has mode-aware limits and persists `fullSize`   | Mouse drag on the SE handle grew the window 432x632 → 496x680                                                                                                |
| Extra background outside the card | `.obsidian-shell` painted a full-window background; `.ob-win` had forced min sizes and the media query forced an overflowing width                                                             | `html/body/#root/.obsidian-shell` transparent; 16 px inset; only `.ob-win` paints; removed forced sizes and overflow rule                           | Alpha screenshot: extreme corners ≤ 2/255 alpha; gutter contains only the card shadow                                                                        |
| SVG shown as code                 | Fence parser did not handle CRLF, spaces after the language, or unclosed/streaming fences; sanitizer lowercased names but the allowlist stored camelCase, stripping `viewBox`, gradients, etc. | Case-normalized allowlists; robust fence tokenizer; inline XML declaration stripped; raw inline SVG supported; streaming merge is fence/token aware | Fixture renders inline with `viewBox`, gradient, and text; unit tests cover CRLF, space-after-language, uppercase/raw SVG, script/event/external-ref removal |

## Additional defects found while verifying

| Defect                                                                                                            | Fix                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| SVG download button displayed JavaScript source because `\"` inside a double-quoted `onclick` attribute closed it | Replaced all artifact inline handlers with one delegated React handler using `data-ob-act`                          |
| `computer:capture-screen` failed with `Cannot read properties of undefined (reading 'length')`                    | `validatePayloadSize` now tolerates optional `undefined` IPC arguments (treats them as 0 bytes)                     |
| Renderer anchor downloads (SVG, JSON backup) silently did nothing in Electron                                     | Added `artifact:save` IPC backed by `dialog.showSaveDialog` + `fs.writeFile`; used by SVG and "Export all sessions" |
| Full-mode test assumed a preset size even after a mode round-trip                                                 | Test now covers both the preset footprint and the persisted user-resized footprint                                  |
| Video-reader test pinned a Chrome extension version folder                                                        | Test discovers the sample clip across installed versions and skips when absent                                      |

## Verified interaction matrix (desktop)

| Feature                              | Status      | Evidence                                                                                            |
| ------------------------------------ | ----------- | --------------------------------------------------------------------------------------------------- |
| Existing engine preserved            | ✅          | Engine modules unchanged; Obsidian surface uses the same preload/IPC contracts                      |
| Design fidelity                      | ✅          | Supplied palette, glass card, orb, header, rail, composer, transitions preserved                    |
| Window drag / resize                 | ✅          | Real mouse input against the native window                                                          |
| Pin / minimize / close / mode switch | ✅          | Wired to `window:*` IPC (existing, unchanged handlers)                                              |
| Voice start/stop wiring              | ✅          | Calls existing `gemini.connect` / `disconnect`; live audio unverified                               |
| Streaming text merge                 | ✅          | Unit tests cover prose, fences, split backticks, newlines                                           |
| SVG sanitize/render                  | ✅          | Allowlist preserves viewBox/gradients; removes scripts, events, foreignObject, external hrefs/url() |
| SVG copy / download                  | ✅          | Clipboard contained the serialized SVG; save dialog wrote a valid 581-byte SVG                      |
| JSON backup export                   | ✅          | Save dialog wrote valid JSON via `artifact:save`                                                    |
| Screen capture                       | ✅          | IPC returned a 1920x1080 JPEG                                                                       |
| Hardware telemetry                   | ✅          | Polled from the existing telemetry IPC                                                              |
| Unsupported parameters               | ✅          | Temperature, max tokens, system prompt, pitch/rate, TTS/continuous are disabled with notes          |
| Ask all models                       | ✅ (honest) | Runs a multi-perspective prompt on the configured live model; label states single-model             |

## Remaining unverified (needs a real Gemini key)

| Scenario                                                | Why unverified                                              |
| ------------------------------------------------------- | ----------------------------------------------------------- |
| Live voice session, audio playback, interruption        | No provider API key on this machine                         |
| Caption synchronization during a real stream            | Same                                                        |
| Model-generated SVG in a live response                  | Same; rendering pipeline verified with fixtures             |
| End-to-end browser/desktop automation from this surface | Engine paths are unit-tested; no live session was available |

## Security notes

- Model, web, and user content is untrusted. Markdown text is escaped before
  formatting; only the sanitized SVG subtree is inserted as markup.
- SVG sanitizer: allowlisted elements/attributes, case-normalized, size/node
  limits, strips `<script>`, event handlers, `foreignObject`, external
  `href`/`xlink:href`, and external `url()` paint references.
- The `artifact:save` channel only accepts `svg`, `md`, or `json` filenames;
  SVG content must start with `<svg` or an XML declaration; the user chooses the
  destination in a native dialog.
- API keys are never logged and remain masked in the UI.
- No renderer REST calls; all engine communication goes through `contextBridge`.

## Commands used

```powershell
npm run typecheck        # all clean
npm test                 # 832 passed, 4 skipped
npm run build:desktop    # success
npm run desktop          # launched; renderer paint confirmed
```

## Files added / modified for the fixes

```
apps/desktop-hud/src/renderer/obsidian/markdown.ts        (robust fences + delegated artifact markup)
apps/desktop-hud/src/renderer/obsidian/svg-sanitize.ts    (case-normalized allowlist)
apps/desktop-hud/src/renderer/obsidian/stream-merge.ts    (new, fence-aware merge)
apps/desktop-hud/src/renderer/ObsidianHUD.tsx             (drag/resize, delegated actions, native save)
apps/desktop-hud/src/renderer/styles/obsidian.css         (card-only surface, resize layer)
apps/desktop-hud/src/renderer/App.tsx                     (uses mergeStreamedText)
apps/desktop-hud/src/main/index.ts                        (artifact:save, payload-size fix)
apps/desktop-hud/src/main/preload.ts                      (artifacts.save bridge)
tests/unit/desktop/obsidian-artifacts.test.ts             (new: 20 tests)
tests/unit/desktop/hud-display-modes.test.ts              (persisted full size)
tests/unit/desktop/video-reader.test.ts                   (version-independent fixture)
```

## Conclusion

The four reported regressions are fixed and verified on the real Windows
window: drag, resize, card-only transparency, and inline SVG rendering. The
remaining gap is live-provider verification, which requires a valid Gemini API
key.

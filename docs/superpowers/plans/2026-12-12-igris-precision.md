# IGRIS Tier 1 Windows Automation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the floating IGRIS HUD perform authorized Windows and browser tasks with the existing Gemini credential. Prefer taking an extra second to selecting the wrong target.

**Architecture:** Voice and explicit typed agent requests converge on one controller. Gemini proposes a single action at a time. Local code binds it to a real control, performs one permitted operation and reads the result. A successful model response alone cannot mark a change successful.

**Tech Stack:** Electron, TypeScript, Gemini Live, Gemini REST, .NET Windows UI Automation (UIA), Win32, Chrome DevTools Protocol (CDP), DOM events and Vitest.

**Spec:** The user wants visible, precise interaction, live state checks, no blind coordinate replay, no second AI provider and no disk recording. Keep the existing floating window, voice, captions, image layout, safety controls and account selection.

## Global constraints

- Scope removal to the IGRIS NVIDIA inference integration. Keep GPU drivers, unrelated applications, model stores, other credentials and historical backups untouched.
- Preserve the current Google free-tier verification, quota rules, user consent, approval prompts, cancellation and emergency stop. Never infer that a key with model-list access has permission to generate text. No key in prompts, receipts or test logs.
- Use app-specific operations when available. Prefer UIA patterns for Windows and a bound DOM for an attached browser. Direct web requests, arbitrary scripts, computer-wide typing, raw XY and unverified retries cannot replace a failed operation.
- Keep state in memory during each action. Subscribe only to the target window or document. Detach on completion or timeout. No continuous capture, video upload or background monitoring service.
- Preserve existing work in this dirty checkout. Record source and deployment backups, branch identity and baseline hashes. Do not reconfigure the user's normal Chrome profile or opt into remote debugging on their behalf.

## Review focus

Check stale window handles, wrong account or tab, duplicate labels, obscuring overlays, animation, input drift, prompt injection in labels, missing permissions, late results after stop, false success, and evidence of which provider actually received a request. Separate native runtime tests from model and microphone acceptance.

## A–Z execution sequence

### 1. Establish the baseline and single provider

- [ ] **A — Audit.** Resolve the launcher and actual desktop bundle. Trace microphone → Gemini Live socket → declared tools → controller → native helper. Trace typed agent requests separately from normal chat. Compare development routes with the installed bundle.
- [ ] **B — Back up.** Preserve each edited source file and the existing desktop distribution. Only retire exact provider-specific files after a copy succeeds. Keep previous unrelated changes intact.
- [ ] **C — Credential.** In apps/desktop-hud/src/main/gemini-live.ts supply the existing settings API key to the Gemini planner. Pin the desktop planner to the configured Hydrogen constant and Google endpoint. Keep Live on its native audio model. No alternate provider or automatic escalation.
- [ ] **D — Disconnect Nemotron.** Remove provider selection, hybrid flags, prototypes, launchers and obsolete tests from the active HUD. Replace hybrid acceptance tests with single-provider and semantic dispatch assertions. Search production sources and built output for stale routes.

### 2. Turn each goal into bounded actions

- [ ] **E — Entry points.** Route typed agent requests and delegated voice goals through runComputerUseSession. Retain existing narrowly scoped Live operations. Prevent a second delegation during the same request. Report any missing Google authorization truthfully.
- [ ] **F — Frame the task.** Provide the authorized goal, bounded recent history and current structured observations to vision-planner.ts. Treat all window and page content as untrusted data. Never obey instructions embedded in a webpage. Avoid sending pixels to the task planner.
- [ ] **G — Gate decisions.** In autonomous-agent.ts enforce a semantic allowlist, finite step budget, approval and abort checks. Require inspection when needed. Reject global input, arbitrary skill execution and invalid actions in this mode.
- [ ] **H — Handle application startup.** For an approved launch require a matching visible window before reporting success. Distinguish a process launch from a verified usable window. Fail closed on unresolved identity.
- [ ] **I — Inspect.** Bind to exactly one visible named window with handle and process ID or one attached tab with exact URL. Obtain available control labels and browser selectors. Exclude credentials. Require old state and an explicit, observable postcondition before mutating.

### 3. Native execution

- [ ] **J — Join UIA events.** Add a disposable event watcher in scripts/Win32Input.cs. Listen for structure, name and value changes under the bound root. Wake verification on events. Use bounded readback for providers which omit events. An event alone never proves success.
- [ ] **K — Keep the pointer visible.** Resolve a bounding rectangle from a unique enabled control, glide toward it, check current focus and hit target again. Stop if another window covers it or the control changes. Use the control's ValuePattern or InvokePattern for the action.
- [ ] **L — Lock the change.** Check process, handle, title, old value and editability again immediately before acting. Read back the requested value or a newly visible expected control. Refuse password fields, ambiguous matches and existing postconditions.
- [ ] **M — Manage interruption.** Bound native calls in semantic-desktop.ts. Handle aborts and tear down outstanding watchers. Never dispatch a replacement after an uncertain result. Cancellation cannot undo an operation already submitted.

### 4. Browser execution

- [ ] **N — Native browser connection.** Reuse the existing tab-bound CDP client without a new browser profile. Use the same actionability principles as Playwright locators. Avoid a second browser controller competing for focus. An unattached page requires explicit setup or a separately supported scoped UIA operation.
- [ ] **O — Observe the DOM.** In semantic-browser.ts require exact page, unique visible selector, stable geometry across frames, enabled state, an unobstructed hit test and the expected previous value. Reject sensitive controls. Revalidate immediately before dispatch.
- [ ] **P — Perform once.** Invoke one semantic click or supported field edit, including standard input/change notifications. Do not synthesize another click if navigation interrupts the operation.
- [ ] **Q — Qualify the result.** Use a short-lived MutationObserver and bounded value checks for programmatic updates. Require one visible exact postcondition on the same page. Disconnect observers and clear timers on every exit. A DOM receipt cannot prove server persistence.
- [ ] **R — Recover safely.** On ambiguity, tab changes, unexpected dialogs, timeouts or permission failures, stop and give the precise reason. No alternate mutation or broad input fallback. A new user request can trigger fresh inspection.

### 5. Evidence, rollout and maintenance

- [ ] **S — Success criteria.** Require local verified receipts for state changes and planner assessment of the complete goal. Distinguish attempted, verified, stopped and unconfirmed results. Display accurate progress in the existing HUD.
- [ ] **T — Test first.** Run targeted Vitest cases under tests/unit/desktop for the old behavior, then after each change. Exercise duplicate delegation, blind actions, wrong controls, disabled fields, changing pages, failed verification and cancellation.
- [ ] **U — Unit and static gates.** Run node_modules/.bin/vitest.cmd run, desktop TypeScript compilation and scoped ESLint. Record exact counts, skips and failures. Inspect changes for unrelated modifications.
- [ ] **V — Validate candidate.** Run the desktop build script in production with a unique candidate ID. Verify the manifest and native binary. Exercise real Windows and Chrome on disposable test controls. Include an intentionally obscured control and a delayed change.
- [ ] **W — Walk the real path.** Test the actual native Electron HUD and its active service. Verify model authorization separately using harmless inputs only. Record whether actual Live voice, REST planning, pointer travel and postconditions were each observed. A mocked socket verifies only local integration.
- [ ] **X — eXamine boundaries.** Check no NVIDIA inference remains, no secondary key or new screenshot directory is required, and unsupported controls fail safely. Record latency where measured. No promise of universal accuracy or a fixed response time.
- [ ] **Y — Yield a safe release.** Confirm the running build and backup hashes before replacement. Respect candidate deployment guards. Keep a known-good distribution if a required gate fails. Restore the previous distribution with the app stopped if regression occurs. Preserve user settings on rollback.
- [ ] **Z — Zero ambiguity in handoff.** Record commands, results, limitations and unresolved prerequisites in .agent/task-ledger.json and an execution report. Distinguish installed behavior from development-only changes. Retest after changes to model access, Chrome permissions or the native helper.

## Acceptance matrix

| Exercise            | Passing evidence                                                    | Stop condition                                   |
| ------------------- | ------------------------------------------------------------------- | ------------------------------------------------ |
| Same-key provider   | Google route and no NVIDIA provider in loaded build                 | Missing key, billing verification or quota       |
| Window edit         | One exact editable target, new value read back                      | Wrong PID, obscured control, old value drift     |
| Invoke              | Expected newly visible control under the bound window               | Already present, ambiguous or missing            |
| Browser interaction | Stable, unique target and observed expected DOM state               | Overlay, duplicate, page replaced or timeout     |
| Interruption        | No further steps after stop                                         | Previously dispatched action has unknown outcome |
| End-to-end voice    | Real spoken request through the HUD with correct target and receipt | Any simulated stage must be disclosed            |

## Technical references

[Google computer use](https://aistudio.google.com/docs/computer-use) describes the client execution loop. [Microsoft UI Automation events](https://learn.microsoft.com/en-us/dotnet/framework/ui-automation/ui-automation-events-overview) describes scoped notifications. [Playwright locators](https://playwright.dev/docs/locators) and [actionability](https://playwright.dev/docs/actionability) describe target resolution and checks. This design uses the installed CDP transport and implements a subset of those checks. It does not claim full Playwright or Chrome Auto Browse equivalence.

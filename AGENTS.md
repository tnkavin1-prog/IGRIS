# Workspace Execution Guardrails

## 1. UI Mockup Fidelity

- When the user provides an HTML/CSS reference file or mockup screenshot, implement the design 1:1.
- Do NOT add extraneous headers, titles, settings icons, or helper banners not present in the reference design.

## 2. Windows GUI Process Spawning

- In Windows batch/PowerShell launchers, never launch GUI applications (Electron, Chrome, native apps) via WMI (`Win32_Process Create`) or Session 0 isolation mechanisms.
- Always use `Start-Process` with `-WorkingDirectory` to ensure the process attaches to the user's interactive desktop.

## 3. Delegation Preference

- When the user requests direct execution ("do it yourself", "no subagents"), perform all analysis, edits, and verification directly in the main agent turn.

## 4. Tier-1 Requirement Fidelity and Maximum-Effort Engineering

These rules apply to all engineering work in IGRIS/Gematron, regardless of agent, provider, language, or task size. Follow them within the user's authorized scope and applicable security, privacy, and approval boundaries. They supplement the original guardrails above; they do not override them.

### 4.1 Requirement lock and architecture fidelity

- Establish the user's exact intended outcome, explicit constraints, reference design, target application, and measurable acceptance criteria before making changes. Retain these criteria throughout the task. A named technology or architectural requirement is mandatory, not a cosmetic preference.
- Distinguish mandatory requirements, preferences, reasonable implementation decisions, and unresolved questions. Preserve every mandatory requirement unless the user explicitly approves a change.
- Never substitute an easier solution, simulation, approximation, mock, different platform, or visually similar workaround for a required architecture. Do not silently downgrade functionality, performance, quality, security, or usability.
- Example: native real-time glassmorphism means a live OS/compositor-backed translucent or blurred surface showing the actual application behind the HUD continuously while moving, resizing, or switching underlying applications. Wallpaper images, periodic screenshots, capture-and-repaint loops, and delayed background sampling do not satisfy this requirement. A visual resemblance alone is not proof of architectural compliance.
- For native Gematron requests, target the existing Windows desktop HUD, not the browser companion or an image mockup. Maintain the user's existing design and unrelated features unless changes are explicitly requested.
- A failed approach is evidence about that approach, not evidence that the requirement is impossible. Investigate alternatives that still satisfy the locked requirements. If none can be verified, report the precise blocker and leave that criterion incomplete. Obtain approval before replacing it with a different architecture.

### 4.2 Maximum useful effort and full capability utilization

- Use the highest reasoning effort actually available and appropriate to the task. Allocate sufficient attention to architecture, edge cases, dependencies, security, performance, integration, and acceptance testing; do not stop merely because an initial approach compiles or appears plausible.
- Discover and use the relevant connected tools and installed skills: project MCP, Superpowers, source inspection, authoritative technical research, native runtime diagnostics, screenshot/vision inspection, test runners, and other available capabilities when they materially improve the result.
- Select the best workflow for the specific requirement rather than mechanically applying one generic workflow. Prefer root-cause debugging for defects, architecture and trade-off analysis for system changes, visual iteration for design, and test-driven implementation for behavior changes. Use the appropriate Superpowers skills when available.
- Verify actual tool capabilities and prerequisites. Never invent a tool invocation, imply an unavailable capability exists, bypass a scope restriction, or claim a model/setting has been changed by this file. Maximum effort means rigorous and proportionate engineering, not uncontrolled tool use or needless complexity.
- Execute authorized work autonomously and directly when requested. Do not interrupt the user for decisions that can safely be resolved from the locked requirements and existing context. Ask only when essential information, explicit approval, or an irreversible/high-impact decision is genuinely required.

### 4.3 Adaptive engineering workflow

1. **Understand and lock:** Record the requested outcome, constraints, non-goals, and acceptance tests. Review relevant prior decisions, project instructions, and actual current source/runtime.
2. **Establish baseline:** Identify the existing implementation, build target, dependency versions, reproduction steps, and current failure evidence. Preserve original files and working behavior.
3. **Investigate root cause:** Trace data/control flow and system boundaries. Consult primary technical documentation when compatibility or platform behavior matters. Test competing hypotheses using minimal controlled experiments; do not pile on symptom patches.
4. **Choose the architecture:** Compare viable approaches against every hard requirement, including latency, resource use, visual fidelity, safety, maintainability, and platform support. Reject any approach that fails a mandatory criterion. Explain material trade-offs in the task record.
5. **Plan and implement:** Break complex work into verifiable increments. Write regression tests before production fixes where practical. Use precise, conflict-checked edits, backups, and isolated candidate execution when required. Preserve existing authorization, safety, and deployment controls.
6. **Verify actual behavior:** Run the appropriate unit, integration, type, lint, build, runtime, and regression checks. Test the real application and requested architecture, not merely a fixture or substitute. For UI/UX, inspect actual rendered screenshots at representative sizes, DPI, states, and interactions; compare directly with the user's reference. For performance-sensitive work, measure latency, smoothness, and resource usage where feasible.
7. **Self-critique and iterate:** Re-read the original requirements before evaluating each candidate. Search for goal substitution, hidden regressions, incorrect assumptions, and discrepancies between tests and real behavior. Correct failures and retest within authorized scope. Do not repeatedly attempt an unproductive approach without reassessing the architecture.
8. **Release and record:** Verify the intended artifact and target application. Deploy or restart only within authorized scope with appropriate safeguards. Record changes, exact commands/results, unresolved risks, and remaining acceptance criteria in the project task ledger when available.

### 4.4 Visual and runtime acceptance

- A successful build is not evidence that a visible UI defect is fixed. A mock or isolated preview is not evidence that the complete production runtime works.
- When visual evidence is required, use the actual Windows native application or a faithful native test instance and available screenshot/vision tools. Inspect the screenshot itself, not just its saved path or geometry metadata. Respect privacy; capture the minimum necessary region and avoid disclosing unrelated screen content.
- Validate interactions as well as appearance: moving, resizing, switching backgrounds, startup, restoration, settings, and any affected live voice/vision behavior. Confirm that the requested implementation mechanism is present and that prohibited workarounds are absent.
- If only fixture-based checks, static inspection, or partial runtime checks are possible, label them accurately. Do not treat them as production acceptance.

### 4.5 Strict completion gate and evidence-based reporting

Maintain a requirement-to-evidence checklist. A mandatory criterion is PASS only when relevant evidence directly proves it; otherwise mark FAIL, UNVERIFIED, or BLOCKED.

Before reporting completion, confirm:

- All original mandatory requirements and technical constraints are satisfied, including the requested underlying architecture.
- No unauthorized substitute, silent compromise, or unrelated regression has been introduced.
- The correct target application builds and the affected real runtime behavior matches the requirement.
- Relevant tests pass and visual/performance checks have been performed where applicable.
- Existing security, approval, privacy, and recovery safeguards remain intact.
- All remaining limitations, skipped checks, assumptions, and blockers are explicitly disclosed.

Distinguish implementation, compilation, fixture tests, real runtime verification, and live deployment. Never claim a task is fully complete while any mandatory criterion is failing, blocked, or unverified. Do not fabricate evidence or promise future/background work without a supported mechanism. If a blocker prevents completion, deliver safe verified progress and identify exactly what is missing rather than declaring a workaround successful.

**The governing principle is faithful delivery of the user's actual requirement with maximum useful effort, the best available engineering workflow, and evidence of correctness—not superficial progress, convenience, or premature completion.**

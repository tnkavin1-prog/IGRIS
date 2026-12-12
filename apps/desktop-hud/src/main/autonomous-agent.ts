import { EventEmitter } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import type { CaptureResult } from './types.js';
import { computerOperator } from './computer-operator.js';
import { screenGrounding, type ScreenGroundingService } from './screen-grounding.js';
import { ComputerVisionService } from './computer-vision.js';
import { AppManagerService } from './app-manager.js';
import { NativeInputService } from './native-input.js';
import { retry } from './reliability.js';
import type { AgentMode, AgentPlanner } from './vision-planner.js';
import type { SecurityAuditor } from './security-auditor.js';
import type { SemanticDesktopController } from './semantic-desktop.js';
import type { CDPClient } from './cdp-client.js';
import { semanticBrowserAction, type BrowserAction } from './semantic-browser.js';

export interface AgentObservation {
  timestamp: number;
  screenshot?: CaptureResult;
  screenText?: string;
  windows: Array<{
    title: string;
    processName: string;
    isVisible?: boolean;
    isIconic?: boolean;
    isForeground?: boolean;
    bounds?: { x: number; y: number; width: number; height: number };
  }>;
  cursor: { x: number; y: number };
  activeWindow?: string;
}
export interface AgentStep {
  id: string;
  description: string;
  /** Why the planner chose this action, surfaced as visible thinking. */
  intent?: string;
  expectedOutcome?: string;
  action: string;
  params: Record<string, unknown>;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  result?: any;
  error?: string;
  attempts: number;
  maxAttempts: number;
}
export interface AgentSession {
  id: string;
  goal: string;
  /** Semantic control sessions never fall back to blind pointer input. */
  mode?: AgentMode;
  /** Advisory visible plan produced before the first visual mutation. */
  plan?: string[];
  status: 'planning' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  steps: AgentStep[];
  currentStepIndex: number;
  startedAt: number;
  completedAt?: number;
  error?: string;
  iterations: number;
  maxIterations: number;
}
export interface AgentOptions {
  maxIterations?: number;
  stepTimeoutMs?: number;
  autoApprove?: boolean;
  /**
   * Planning surface. Defaults to semantic when a semantic desktop controller
   * is configured, otherwise the legacy visual planner.
   */
  mode?: AgentMode;
  /**
   * Animate pointer travel before clicking. Visual sessions enable this so the
   * cursor can be watched; legacy sessions keep the old instant click behavior.
   */
  smoothPointer?: boolean;
  planner?: AgentPlanner;
  computerVision?: ComputerVisionService;
  appManager?: AppManagerService;
  nativeInput?: NativeInputService;
  grounding?: ScreenGroundingService;
  onObservation?: (obs: AgentObservation) => void;
  onPlan?: (plan: string[]) => void;
  onThinking?: (iteration: number) => void;
  onStepStart?: (step: AgentStep) => void;
  onStepComplete?: (step: AgentStep, result: any) => void;
  onStepFail?: (step: AgentStep, error: string) => void;
  onGoalComplete?: (session: AgentSession) => void;
  onGoalFail?: (session: AgentSession, error: string) => void;
}

export function mapScreenshotPoint(
  shot: CaptureResult,
  x: unknown,
  y: unknown,
): { x: number; y: number } {
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < 0 ||
    y < 0 ||
    x >= shot.width ||
    y >= shot.height
  ) {
    throw new Error('Action coordinates are outside the observed screenshot.');
  }
  if (!shot.screenBounds)
    throw new Error('Screenshot-to-desktop coordinate mapping is unavailable.');
  return {
    x: Math.round(shot.screenBounds.x + (x * shot.screenBounds.width) / shot.width),
    y: Math.round(shot.screenBounds.y + (y * shot.screenBounds.height) / shot.height),
  };
}

export class AutonomousAgent extends EventEmitter {
  private currentSession: AgentSession | null = null;
  private isRunning = false;
  private controller: AbortController | null = null;
  private options: AgentOptions;
  private planner?: AgentPlanner;
  private vision: ComputerVisionService;
  private manager: AppManagerService;
  private input: NativeInputService;
  private grounding: ScreenGroundingService;
  private auditor?: SecurityAuditor;
  private semanticDesktop?: SemanticDesktopController;
  private cdp?: CDPClient;
  private forceSemantic = false;
  private structuredOnly = false;
  private defaultMode?: AgentMode;
  private defaultSmoothPointer = false;

  constructor(options: AgentOptions = {}) {
    super();
    this.options = options;
    this.planner = options.planner;
    this.vision = options.computerVision || new ComputerVisionService();
    this.manager = options.appManager || new AppManagerService();
    this.input = options.nativeInput || new NativeInputService();
    this.grounding = options.grounding || screenGrounding;
  }
  public configure(
    planner: AgentPlanner,
    services: {
      computerVision: ComputerVisionService;
      appManager: AppManagerService;
      nativeInput: NativeInputService;
      auditor?: SecurityAuditor;
      semanticDesktop?: SemanticDesktopController;
      cdp?: CDPClient;
      forceSemantic?: boolean;
      structuredOnly?: boolean;
      defaultMode?: AgentMode;
      defaultSmoothPointer?: boolean;
    },
  ): void {
    if (this.isRunning) throw new Error('Cannot reconfigure a running autonomous session.');
    this.planner = planner;
    this.vision = services.computerVision;
    this.manager = services.appManager;
    this.input = services.nativeInput;
    this.auditor = services.auditor;
    this.semanticDesktop = services.semanticDesktop;
    this.cdp = services.cdp;
    this.forceSemantic = services.forceSemantic === true;
    this.structuredOnly = services.structuredOnly === true;
    this.defaultMode = services.defaultMode;
    this.defaultSmoothPointer = services.defaultSmoothPointer === true;
  }
  public async startSession(
    goal: string,
    options: Partial<AgentOptions> = {},
  ): Promise<AgentSession> {
    if (this.isRunning) throw new Error('Autonomous agent is already running a session.');
    if (!goal.trim()) throw new Error('An autonomous goal is required.');
    if (!this.planner) throw new Error('Autonomous vision planner is not configured.');
    const settings = { ...this.options, ...options };
    if (this.forceSemantic && settings.mode === 'visual')
      throw new Error('This provider requires semantic execution; visual mode is unavailable.');
    const mode = this.forceSemantic
      ? 'semantic'
      : (settings.mode ?? this.defaultMode ?? (this.semanticDesktop ? 'semantic' : 'visual'));
    if (mode === 'semantic' && !this.semanticDesktop)
      throw new Error('Semantic agent mode requires an available semantic desktop controller.');
    this.isRunning = true;
    this.controller = new AbortController();
    const signal = this.controller.signal;
    const session: AgentSession = {
      id: `agent_${Date.now()}`,
      goal,
      mode,
      status: 'running',
      steps: [],
      currentStepIndex: 0,
      startedAt: Date.now(),
      iterations: 0,
      maxIterations: Math.max(
        1,
        Math.min(
          this.forceSemantic ? 12 : 50,
          Number.isFinite(settings.maxIterations)
            ? Math.floor(settings.maxIterations!)
            : this.forceSemantic
              ? 12
              : 30,
        ),
      ),
    };
    this.currentSession = session;
    this.emit('session:started', session);
    try {
      await computerOperator.initialize();
      const catalog = computerOperator.getCapabilities();
      let failures = 0;
      while (!signal.aborted && session.iterations < session.maxIterations) {
        session.iterations++;
        const before = await this.observe(signal);
        settings.onObservation?.(before);
        this.emit('agent:observe', { session, observation: before });
        // Show the intended route before the cursor starts moving. The plan is
        // advisory: each step still re-checks the live screenshot.
        if (
          !session.plan &&
          session.mode === 'visual' &&
          session.iterations === 1 &&
          typeof this.planner.plan === 'function'
        ) {
          try {
            const plan = await this.planner.plan(goal, before, signal);
            signal.throwIfAborted();
            if (Array.isArray(plan) && plan.length > 0) {
              session.plan = plan;
              settings.onPlan?.(plan);
              this.emit('agent:plan', { session, plan });
            }
          } catch (error) {
            if (signal.aborted) throw error;
            this.emit('agent:plan-failed', {
              session,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        settings.onThinking?.(session.iterations);
        this.emit('agent:thinking', { session, iteration: session.iterations });
        const decision = await this.planner.next(session, before, catalog, signal);
        signal.throwIfAborted();
        if (decision.status === 'blocked' || decision.requiresApproval)
          throw new Error(`User confirmation required: ${decision.description}`);
        if (decision.status === 'complete') {
          const after = await this.observe(signal);
          const verification = await this.planner.verify(goal, before, after, undefined, signal);
          signal.throwIfAborted();
          if (
            session.mode === 'semantic' &&
            !session.steps.some((s) => s.status === 'completed' && s.result?.verified === true)
          )
            throw new Error('No verified semantic mutation supports completion.');
          if (!verification.goalAchieved)
            throw new Error(`Goal completion was not verified: ${verification.evidence}`);
          session.status = 'completed';
          break;
        }
        if (
          session.steps.some(
            (previous) =>
              previous.action === decision.action &&
              (previous.status === 'failed' ||
                (mode === 'semantic' &&
                  !decision.action.startsWith('inspect_') &&
                  decision.action !== 'wait')) &&
              isDeepStrictEqual(previous.params, decision.params),
          )
        ) {
          throw new Error('Planner repeated a mutation; stopped to avoid duplicate side effects.');
        }
        const step: AgentStep = {
          id: `step_${session.id}_${session.steps.length}`,
          description: decision.description,
          ...(decision.intent ? { intent: decision.intent } : {}),
          expectedOutcome: decision.expectedOutcome,
          action: decision.action,
          params: decision.params,
          status: 'running',
          attempts: 1,
          maxAttempts: 1,
        };
        session.steps.push(step);
        session.currentStepIndex = session.steps.length - 1;
        settings.onStepStart?.(step);
        this.emit('agent:step-start', { session, step });
        const started = Date.now();
        this.auditor?.logAudit('agent:step-started', 'operator', {
          sessionId: session.id,
          stepId: step.id,
          action: step.action,
        });
        try {
          step.result = await this.execute(
            step,
            before,
            signal,
            mode,
            settings.smoothPointer ?? this.defaultSmoothPointer,
          );
        } catch (error) {
          step.result = {
            success: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
        signal.throwIfAborted();
        if (Date.now() - started > (settings.stepTimeoutMs ?? 60_000))
          throw new Error('Action exceeded its time budget; no retry was attempted.');
        const after = await this.observe(signal);
        settings.onObservation?.(after);
        this.emit('agent:observe', { session, observation: after });
        const verification = await this.planner.verify(goal, before, after, step, signal);
        signal.throwIfAborted();
        const succeeded =
          step.result?.success !== false &&
          step.result?.verified !== false &&
          verification.succeeded &&
          (session.mode !== 'semantic' ||
            step.action.startsWith('inspect_') ||
            step.action === 'wait' ||
            step.result?.verified === true);
        this.auditor?.logAudit('agent:step-verified', 'operator', {
          sessionId: session.id,
          stepId: step.id,
          action: step.action,
          success: succeeded,
          goalAchieved: succeeded && verification.goalAchieved,
        });
        if (succeeded) {
          step.status = 'completed';
          failures = 0;
          settings.onStepComplete?.(step, { ...step.result, evidence: verification.evidence });
          this.emit('agent:step-complete', { session, step, result: step.result });
          if (
            verification.goalAchieved &&
            (session.mode !== 'semantic' ||
              session.steps.some((s) => s.status === 'completed' && s.result?.verified === true))
          ) {
            session.status = 'completed';
            break;
          }
        } else {
          step.status = 'failed';
          failures++;
          step.error =
            step.result?.error || verification.evidence || 'Visible outcome could not be verified.';
          settings.onStepFail?.(step, step.error!);
          this.emit('agent:step-fail', { session, step, error: step.error });
          if (session.mode === 'semantic')
            throw new Error(
              'Semantic step failed or was not verified; stopped without alternate mutation.',
            );
          if (failures >= 3) throw new Error('Three consecutive actions could not be verified.');
        }
        this.emit('session:updated', session);
      }
      if (session.status === 'running')
        throw new Error(
          `Max iterations (${session.maxIterations}) reached without verified completion.`,
        );
    } catch (err) {
      if (signal.aborted) session.status = 'cancelled';
      else {
        session.status = 'failed';
        session.error = err instanceof Error ? err.message : String(err);
        const active = session.steps.at(-1);
        if (active?.status === 'running') {
          active.status = 'failed';
          active.error = session.error;
        }
        settings.onGoalFail?.(session, session.error);
        this.emit('session:failed', session);
      }
    } finally {
      session.completedAt = Date.now();
      await this.input.releaseAllInputStates().catch(() => undefined);
      this.isRunning = false;
      this.controller = null;
    }
    if (session.status === 'completed') {
      settings.onGoalComplete?.(session);
      this.emit('session:completed', session);
    }
    return session;
  }
  public async stopSession(): Promise<{ stopped: boolean }> {
    this.controller?.abort();
    if (this.currentSession && this.isRunning) {
      this.currentSession.status = 'cancelled';
      this.emit('session:cancelled', this.currentSession);
    }
    await this.input.releaseAllInputStates();
    return { stopped: true };
  }
  public getSession(): AgentSession | null {
    return this.currentSession
      ? { ...this.currentSession, steps: [...this.currentSession.steps] }
      : null;
  }
  public isSessionRunning(): boolean {
    return this.isRunning;
  }
  private async observe(signal: AbortSignal): Promise<AgentObservation> {
    signal.throwIfAborted();
    const screenshot = this.structuredOnly
      ? undefined
      : await retry(
          () => this.vision.captureScreen(undefined, { maxWidth: 1280, maxHeight: 720 }),
          { timeoutMs: 4000, predicate: () => !signal.aborted },
        );
    const windows = await this.manager.listRunningWindows();
    const cursor = await this.input.getCursorPosition();
    // Which window owns the foreground is a first-class observation: without
    // it the agent cannot tell that focus moved away mid-task.
    const foreground = windows.find((w) => w.isForeground) ?? windows[0];
    return {
      timestamp: Date.now(),
      ...(screenshot ? { screenshot } : {}),
      windows,
      cursor,
      ...(foreground?.title ? { activeWindow: foreground.title } : {}),
    };
  }
  private async execute(
    step: AgentStep,
    observation: AgentObservation,
    signal: AbortSignal,
    mode: AgentMode,
    smoothPointer: boolean,
  ): Promise<any> {
    const p = step.params;
    const string = (name: string): string => {
      if (typeof p[name] !== 'string' || !String(p[name]).trim())
        throw new Error(`Missing string parameter: ${name}`);
      return p[name] as string;
    };
    const point = (x: string, y: string) => mapScreenshotPoint(observation.screenshot!, p[x], p[y]);
    const optionalDuration = (): number | undefined => {
      if (p.duration_ms === undefined) return undefined;
      if (
        typeof p.duration_ms !== 'number' ||
        !Number.isFinite(p.duration_ms) ||
        p.duration_ms < 0 ||
        p.duration_ms > 5000
      )
        throw new Error('duration_ms must be between 0 and 5000.');
      return p.duration_ms;
    };
    const pointerButton = (): 'left' | 'right' | 'middle' | undefined => {
      if (p.button === undefined) return undefined;
      if (p.button !== 'left' && p.button !== 'right' && p.button !== 'middle')
        throw new Error('button must be left, right or middle.');
      return p.button;
    };
    signal.throwIfAborted();
    if (mode === 'semantic') {
      if (!this.semanticDesktop)
        throw new Error('Semantic agent mode requires an available semantic desktop controller.');
      switch (step.action) {
        case 'semantic_rename_google_doc':
          return this.semanticDesktop.renameGoogleDoc(
            { oldTitle: string('oldTitle'), newTitle: string('newTitle') },
            signal,
          );
        case 'semantic_set_field':
          if (typeof p.oldValue !== 'string' || typeof p.newValue !== 'string')
            throw new Error('Exact old and new values required');
          return this.semanticDesktop.setField(
            {
              windowTitle: string('windowTitle'),
              controlName: string('controlName'),
              oldValue: p.oldValue,
              newValue: p.newValue,
            },
            signal,
          );
        case 'semantic_invoke':
          return this.semanticDesktop.invoke(
            {
              windowTitle: string('windowTitle'),
              controlName: string('controlName'),
              expectedWindowTitle: string('expectedWindowTitle'),
              expectedControlName: string('expectedControlName'),
            },
            signal,
          );
        case 'browser_semantic_action':
          return this.cdp
            ? semanticBrowserAction(this.cdp, p as unknown as BrowserAction, signal)
            : { success: false, verified: false, error: 'CDP unavailable' };
        case 'inspect_window_controls': {
          const title = string('windowTitle');
          const windows = await this.manager.listRunningWindows();
          const matches = windows.filter((w) => w.title === title && w.isVisible && !w.isIconic);
          if (matches.length !== 1)
            return { success: false, verified: false, error: 'No unique exact window' };
          const elements = await this.input.findUIElements(
            typeof p.query === 'string' ? p.query : '',
            String(matches[0]!.hwnd),
          );
          return { success: true, untrusted: true, elements: elements.slice(0, 50) };
        }
        case 'inspect_browser': {
          if (!this.cdp) return { success: false, verified: false, error: 'CDP unavailable' };
          if (typeof p.tabId === 'string' && p.tabId) {
            const page = await this.cdp.readPage(p.tabId);
            return {
              success: true,
              untrusted: true,
              tabId: page.tabId,
              url: page.url,
              controls: page.controls,
              title: page.title,
            };
          }
          return {
            success: true,
            untrusted: true,
            tabs: (await this.cdp.listTabs()).slice(0, 25).map((t) => ({
              id: t.id,
              url: t.url,
              title: t.title,
            })),
          };
        }
        case 'openApp':
        case 'wait':
          break;
        default:
          return {
            success: false,
            verified: false,
            error: 'Legacy unbound input is not allowed in semantic agent mode.',
          };
      }
    }
    switch (step.action) {
      case 'openApp': {
        const name = string('name');
        if (mode === 'semantic' && !/^[\p{L}\p{N} ._+-]{1,80}$/u.test(name))
          return { success: false, verified: false, error: 'Expected a simple application name.' };
        const result = await this.manager.launchApplication(name);
        if (mode === 'semantic' && result.verified !== true)
          return {
            success: false,
            verified: false,
            error: result.error || 'Application window could not be verified.',
          };
        return { ...result, success: result.ok };
      }
      case 'computer_click': {
        const coords = point('x', 'y');
        const button = pointerButton();
        const double = p.double === true;
        const durationMs = optionalDuration();
        if (smoothPointer) {
          return {
            success: await this.input.mouseClickSmooth(coords.x, coords.y, {
              button,
              double,
              ...(durationMs !== undefined ? { durationMs } : {}),
            }),
            ...coords,
          };
        }
        return {
          success:
            button || double
              ? await this.input.mouseClick(coords.x, coords.y, {
                  ...(button ? { button } : {}),
                  ...(double ? { double: true } : {}),
                })
              : await this.input.mouseClick(coords.x, coords.y),
          ...coords,
        };
      }
      case 'computer_type':
        return { success: await this.input.typeText(string('text')) };
      case 'computer_hotkey': {
        if (
          !Array.isArray(p.keys) ||
          !p.keys.length ||
          p.keys.some((key) => typeof key !== 'string')
        )
          throw new Error('keys must be a non-empty string array.');
        return { success: await this.input.sendHotkey(p.keys as string[]) };
      }
      case 'press_key':
        return { success: await this.input.sendHotkey(string('key')) };
      case 'mouse_move': {
        const coords = point('x', 'y');
        const durationMs = optionalDuration();
        return {
          success: smoothPointer
            ? await this.input.mouseMoveSmooth(coords.x, coords.y, durationMs ?? 450)
            : await this.input.mouseMove(coords.x, coords.y),
          ...coords,
        };
      }
      case 'mouse_drag': {
        const start = point('start_x', 'start_y'),
          end = point('end_x', 'end_y');
        if (smoothPointer) {
          const durationMs = optionalDuration();
          return {
            success: await this.input.mouseDragSmooth(start.x, start.y, end.x, end.y, {
              ...(durationMs !== undefined ? { durationMs } : {}),
            }),
            from: start,
            to: end,
          };
        }
        return { success: await this.input.mouseDrag(start.x, start.y, end.x, end.y, 20) };
      }
      case 'click_element': {
        const description = string('description');
        const button = pointerButton();
        const options = {
          containerTitle: typeof p.containerTitle === 'string' ? p.containerTitle : undefined,
          ...(button ? { button } : {}),
          ...(p.double === true ? { double: true } : {}),
        };
        if (smoothPointer) {
          const element = await this.grounding.findElement(description, {
            containerTitle: options.containerTitle,
          });
          if (!element)
            return { success: false, error: `Element not found on screen: "${description}"` };
          // Page coordinates are CSS viewport pixels; the CDP path already
          // targets the correct page node. Physical desktop elements animate
          // like every other visible pointer action.
          if (element.coordinateSpace !== 'css_viewport') {
            return {
              success: await this.input.mouseClickSmooth(element.x, element.y, {
                ...(options.button ? { button: options.button } : {}),
                ...(options.double ? { double: true } : {}),
              }),
              element,
            };
          }
        }
        const result = await this.grounding.clickElement(description, options);
        return { ...result, success: result.ok };
      }
      case 'scroll': {
        if (typeof p.deltaY !== 'number' || !Number.isFinite(p.deltaY) || Math.abs(p.deltaY) > 2000)
          throw new Error('deltaY must be between -2000 and 2000.');
        return { success: await this.input.mouseScroll(p.deltaY) };
      }
      case 'execute_skill': {
        const skillId = string('skillId'),
          action = string('action');
        const definition = computerOperator.registry
          .getSkill(skillId)
          ?.getActions()
          .find((entry) => entry.name === action);
        if (!definition) throw new Error('Unknown skill action.');
        if (definition.dangerous)
          throw new Error(
            'Skill action requires explicit user approval outside the autonomous loop.',
          );
        if (!p.params || typeof p.params !== 'object' || Array.isArray(p.params))
          throw new Error('Skill params must be an object.');
        for (const param of definition.parameters ?? []) {
          if (param.required && (p.params as Record<string, unknown>)[param.name] === undefined)
            throw new Error(`Missing skill parameter: ${param.name}`);
        }
        const result = await computerOperator.executeSkillAction(
          skillId,
          action,
          p.params as Record<string, unknown>,
        );
        return {
          ...result,
          verified: await computerOperator.registry.verifyActionResult(skillId, action, result),
        };
      }
      case 'wait': {
        if (typeof p.ms !== 'number' || !Number.isFinite(p.ms) || p.ms < 0 || p.ms > 5000)
          throw new Error('Wait must be between 0 and 5000 ms.');
        await new Promise<void>((resolve, reject) => {
          const abort = () => {
            clearTimeout(timer);
            reject(new Error('Cancelled'));
          };
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', abort);
            resolve();
          }, p.ms as number);
          signal.addEventListener('abort', abort, { once: true });
        });
        return { success: true };
      }
      default:
        throw new Error(`Unsupported autonomous action: ${step.action}`);
    }
  }
}
export const autonomousAgent = new AutonomousAgent();

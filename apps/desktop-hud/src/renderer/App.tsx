import { romanizeTamil } from './tanglish-display.js';
import { useState, useEffect, useRef, useMemo } from 'react';
import type {
  AgenticTask,
  BoundingBoxTarget,
  ChromeTabInfo,
  ConversationMessage,
  ConversationSessionState,
  CrosshairTarget,
  HardwareTelemetry,
  HUDSettings,
  HudDisplayMode,
  LiveHUDStatus,
  NeuralTelemetry,
  VisualBlackboardLesson,
  WindowItem,
  WorkflowStep,
} from '../main/types.js';
import { CompactHUD } from './CompactHUD.js';
import { AdvancedConsole } from './AdvancedConsole.js';
import { ObsidianHUD } from './ObsidianHUD.js';
import { HudIcon } from './HudIcon.js';
import { SpokenCaption } from './spoken-caption.js';
import { AudioController } from './audio-controller.js';
import { OrderedAudioSender } from './ordered-audio-sender.js';
import type { AudioFrameMetadata } from '../main/audio-timeline.js';
import { SoundEffectsEngine } from './sound-effects.js';
import { loadAppearance, saveAppearance, type HudAppearance } from './appearance.js';
import { resolveInitialDisplayMode } from '../main/display-mode.js';
import { useModeTransition } from './hooks/useModeTransition.js';
import { ResizeHandles } from './ResizeHandles.js';
import { mergeConversationMessage } from './obsidian/stream-merge.js';
import { projectSessionEvent } from '../main/conversation-projection.js';
import './types.js';

function withTimeout<T>(operation: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: number | undefined;
  return Promise.race([
    operation,
    new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => {
    if (timer !== undefined) window.clearTimeout(timer);
  });
}

/**
 * Merge a streamed fragment without corrupting fenced code or inline SVG.
 * (Implementation lives in obsidian/stream-merge.ts so it is unit-testable.)
 */

export function App() {
  const [status, setStatus] = useState<LiveHUDStatus>('idle');
  const [conversation, setConversation] = useState<ConversationMessage[]>([]);
  const displayConversation = useMemo(
    () =>
      conversation.map((message) =>
        message.text && (message.kind === 'user' || message.kind === 'assistant')
          ? { ...message, text: romanizeTamil(message.text) }
          : message,
      ),
    [conversation],
  );
  const [blackboardLesson, setBlackboardLesson] = useState<VisualBlackboardLesson | null>(null);
  const [activeTab, setActiveTab] = useState<ChromeTabInfo | null>(null);
  const [chromeConnected, setChromeConnected] = useState(false);
  const [settings, setSettings] = useState<HUDSettings>({
    apiKey: '',
    modelId: 'gemini-3.8-live',
    voice: 'Kore',
    // The renderer must mirror the secure default of the main process: the
    // HUD may briefly show its own state before the real settings arrive,
    // and it must never claim that actions are auto-approved.
    autoApprove: false,
    alwaysOnTop: true,
    soundEffectsEnabled: true,
    soundVolume: 0.5,
  });
  const [isPinned, setIsPinned] = useState(true);
  const [isMaximized, setIsMaximized] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [taskInterrupted, setTaskInterrupted] = useState(false);
  const [checkpoints, setCheckpoints] = useState<AgenticTask[]>([]);
  const [displayMode, setDisplayMode] = useState<HudDisplayMode>(() => {
    try {
      // Only the full window is a real launch state; the bar and orb are
      // deliberate collapse actions that must not be restored on startup, or
      // the HUD opens as a tiny strip or vanishes entirely.
      return resolveInitialDisplayMode(localStorage.getItem('lumen.displayMode'));
    } catch {
      return 'full';
    }
  });
  const [runningWindows, setRunningWindows] = useState<WindowItem[]>([]);
  const [soundMuted, setSoundMuted] = useState(false);
  const [soundVolume, setSoundVolume] = useState(0.5);
  const [appearance, setAppearance] = useState<HudAppearance>(() => loadAppearance());

  // Autonomous agent state
  const [currentTask, setCurrentTask] = useState<AgenticTask | null>(null);
  const [pendingApproval, setPendingApproval] = useState<{
    task: AgenticTask;
    step: WorkflowStep;
  } | null>(null);
  const [crosshair, setCrosshair] = useState<CrosshairTarget | null>(null);
  const [boundingBox, setBoundingBox] = useState<BoundingBoxTarget | null>(null);
  const [telemetry, setTelemetry] = useState<NeuralTelemetry | null>({
    active: false,
    workflowActive: false,
  });
  const [hardware, setHardware] = useState<HardwareTelemetry | null>(null);

  const audioControllerRef = useRef<AudioController | null>(null);
  const soundEngineRef = useRef<SoundEffectsEngine | null>(null);
  const prevCompletedStepsRef = useRef<number>(0);
  const crosshairTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bboxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const escapeCountRef = useRef(0);
  const lastEscapeTimeRef = useRef(0);
  const displayModeRef = useRef(displayMode);
  const statusRef = useRef(status);
  const sessionGenerationRef = useRef(0);
  const conversationStateRef = useRef<ConversationSessionState>({
    sessionId: '',
    revision: -1,
    messages: [],
  });
  const currentTaskRef = useRef(currentTask);
  useEffect(() => {
    currentTaskRef.current = currentTask;
  }, [currentTask]);

  // Prevent renderer crashes from unhandled promise rejections and errors.
  // Chrome/CDP being unavailable must never kill the HUD window.
  useEffect(() => {
    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      event.preventDefault();
      console.warn('[HUD] Unhandled promise rejection:', event.reason);
    };
    const handleError = (event: ErrorEvent) => {
      console.warn('[HUD] Global error:', event.error?.message || event.message);
      // Don't preventDefault — let the browser handle it, but log it.
    };
    window.addEventListener('unhandledrejection', handleUnhandledRejection);
    window.addEventListener('error', handleError);
    return () => {
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
      window.removeEventListener('error', handleError);
    };
  }, []);

  useEffect(() => {
    saveAppearance(appearance);
  }, [appearance]);

  useEffect(() => {
    displayModeRef.current = displayMode;
  }, [displayMode]);
  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  useEffect(() => {
    try {
      localStorage.setItem('lumen.displayMode', displayMode);
    } catch {
      /* ignore */
    }
    const api = window.geminiHUD?.windowControl;
    if (api) void api.setDisplayMode(displayMode).catch(() => undefined);
  }, [displayMode]);

  useEffect(() => {
    // 1. Initialize Audio Controller & Sound Effects Engine
    const audioSender = new OrderedAudioSender<{ chunk: string; metadata: AudioFrameMetadata }>(
      ({ chunk, metadata }) =>
        withTimeout(
          window.geminiHUD.gemini.sendAudioChunk(chunk, metadata),
          1000,
          'Microphone IPC timeout',
        ),
      (message) => {
        setExportNotice(message);
        handleStopSession();
      },
    );
    const audioCtrl = new AudioController((chunk, metadata) => {
      if (!metadata || !window.geminiHUD?.gemini) return;
      audioSender.push({ chunk, metadata });
    });
    audioCtrl.setVolume(settings.soundVolume ?? 0.5);
    audioCtrl.setMuted(settings.soundEffectsEnabled === false);
    audioControllerRef.current = audioCtrl;
    audioCtrl.onError = (message) => {
      setExportNotice(message);
      handleStopSession();
    };
    let captureEpoch = 0;
    let activeCaptureId: string | null = null;
    let captureStarting = false;
    let lastAudioOutputSequence = -1;

    const soundEngine = new SoundEffectsEngine({
      volume: settings.soundVolume ?? 0.5,
      muted: settings.soundEffectsEnabled === false,
    });
    soundEngineRef.current = soundEngine;

    if (!window.geminiHUD) {
      console.warn('[HUD] window.geminiHUD not detected (running outside Electron?)');
      return;
    }

    // 2. Fetch initial state from Main process
    window.geminiHUD.gemini
      .getSettings()
      .then((st) => {
        setSettings(st);
        if (typeof st.soundVolume === 'number') {
          setSoundVolume(st.soundVolume);
          soundEngine.setVolume(st.soundVolume);
          audioCtrl.setVolume(st.soundVolume);
        }
        if (typeof st.soundEffectsEnabled === 'boolean') {
          const isMuted = !st.soundEffectsEnabled;
          setSoundMuted(isMuted);
          soundEngine.setMuted(isMuted);
          audioCtrl.setMuted(isMuted);
        }
      })
      .catch(() => undefined);

    window.geminiHUD.apps
      .listWindows()
      .then((wins) => {
        if (wins) setRunningWindows(wins);
      })
      .catch(() => undefined);

    window.geminiHUD.windowControl
      .isPinned()
      .then(setIsPinned)
      .catch(() => undefined);
    window.geminiHUD.windowControl
      .isMaximized()
      .then(setIsMaximized)
      .catch(() => undefined);
    window.geminiHUD.cdp
      .getActiveTab()
      .then(setActiveTab)
      .catch(() => undefined);
    window.geminiHUD.cdp
      .getStatus()
      .then((st) => setChromeConnected(st.connected))
      .catch(() => undefined);
    window.geminiHUD.workflow
      .getCurrentTask()
      .then(setCurrentTask)
      .catch(() => undefined);
    window.geminiHUD.workflow
      .listCheckpoints()
      .then(setCheckpoints)
      .catch(() => undefined);

    // 3. Subscribe to IPC Events
    const cleanups: Array<() => void> = [];
    // Keep the complete session projection authoritative. Pace only the visible speech bubble.
    let speech: { id: string; line: SpokenCaption } | null = null;
    let tick: number | undefined;
    const clearSpeech = () => {
      window.clearTimeout(tick);
      tick = undefined;
      speech = null;
    };
    const paint = (messages: ConversationMessage[]) => {
      if (!speech) return setConversation(messages);
      const id = speech.id;
      const current = messages.find((m) => m.id === id);
      if (!current) {
        clearSpeech();
        return setConversation(messages);
      }
      const visible = speech.line.visible(audioCtrl.playbackClock().now);
      setConversation(messages.map((m) => (m.id === id ? { ...m, text: visible } : m)));
      if (visible !== current.text && tick === undefined) {
        tick = window.setTimeout(() => {
          tick = undefined;
          paint(conversationStateRef.current.messages);
        }, 55);
      }
    };
    cleanups.push(clearSpeech);

    cleanups.push(
      window.geminiHUD.windowControl.onMaximizedChanged((max) => {
        setIsMaximized(max);
      }),
    );

    cleanups.push(
      window.geminiHUD.cdp.onActiveTabChanged((tab) => {
        setActiveTab(tab);
        setChromeConnected(true);
      }),
    );

    cleanups.push(
      window.geminiHUD.cdp.onConnectionChanged((connected) => {
        setChromeConnected(connected);
      }),
    );

    if (window.geminiHUD.gemini.onSettingsChanged) {
      cleanups.push(window.geminiHUD.gemini.onSettingsChanged(setSettings));
    }
    cleanups.push(
      window.geminiHUD.gemini.onStatusChanged((newStatus) => {
        statusRef.current = newStatus;
        setStatus(newStatus);
        if (newStatus === 'listening') {
          const epoch = captureEpoch;
          if (activeCaptureId || captureStarting) return;
          captureStarting = true;
          void (async () => {
            const id = await window.geminiHUD.gemini.getAudioStreamId();
            if (epoch !== captureEpoch || !id) return false;
            activeCaptureId = id;
            audioSender.reset();
            audioCtrl.setStreamId(id);
            return audioCtrl.startCapture();
          })()
            .catch(() => false)
            .then((started) => {
              if (epoch === captureEpoch) captureStarting = false;
              if (started || epoch !== captureEpoch || statusRef.current === 'idle') return;
              setExportNotice(
                audioCtrl.lastError ?? 'Microphone unavailable. Check your input device.',
              );
              handleStopSession();
            });
        } else if (['connecting', 'idle', 'closed', 'error'].includes(newStatus)) {
          captureEpoch++;
          activeCaptureId = null;
          captureStarting = false;
          if (newStatus !== 'connecting') sessionGenerationRef.current++;
          audioSender.reset();
          audioCtrl.stopCapture();
          if (speech) {
            clearSpeech();
            setConversation(conversationStateRef.current.messages);
          }
          audioCtrl.clearPlayback();
        }
      }),
    );

    // The main process owns conversation state. The legacy channel remains for
    // local notices and older fixture harnesses, not streamed production history.
    const bridge = window.geminiHUD.gemini;
    let projectionDisposed = false;
    let snapshotPending = false;
    let requiredRevision = -1;
    const recoverSnapshot = () => {
      if (snapshotPending || projectionDisposed || !bridge.getConversationState) return;
      snapshotPending = true;
      let received = false;
      void bridge
        .getConversationState()
        .then((snapshot) => {
          received = true;
          if (projectionDisposed || snapshot.revision < conversationStateRef.current.revision)
            return;
          conversationStateRef.current = snapshot;
          paint(snapshot.messages);
        })
        .catch(() => undefined)
        .finally(() => {
          snapshotPending = false;
          // A new event can arrive while the snapshot IPC is in flight.
          if (
            received &&
            !projectionDisposed &&
            requiredRevision > conversationStateRef.current.revision
          )
            recoverSnapshot();
        });
    };
    if (bridge.onConversationSessionEvent) {
      cleanups.push(() => {
        projectionDisposed = true;
      });
      cleanups.push(
        bridge.onConversationSessionEvent((event) => {
          const previous = conversationStateRef.current;
          if (event.revision <= previous.revision) return;
          const next = projectSessionEvent(previous, event);
          if (next === previous) {
            requiredRevision = Math.max(requiredRevision, event.revision);
            recoverSnapshot();
            return;
          }
          conversationStateRef.current = next;
          const message = event.type === 'upsert' ? event.message : null;
          if (event.type === 'reset' || message?.kind === 'user') clearSpeech();
          if (message?.spoken && message.text) {
            if (speech?.id !== message.id) speech = { id: message.id, line: new SpokenCaption() };
            const { now, end } = audioCtrl.playbackClock();
            speech.line.append(message.text, now, end);
          }
          paint(next.messages);
          if (event.type === 'reset') setBlackboardLesson(null);
        }),
      );
      recoverSnapshot();
    }
    cleanups.push(
      window.geminiHUD.gemini.onConversationMessage((msg) => {
        setConversation((prev) => mergeConversationMessage(prev, msg));
      }),
    );

    cleanups.push(
      window.geminiHUD.gemini.onBlackboardLesson((lesson) => {
        setBlackboardLesson(lesson);
        const markup = typeof lesson?.svgMarkup === 'string' ? lesson.svgMarkup : '';
        if (!/<svg[\s>]/i.test(markup) || !/<\/svg>/i.test(markup)) return;
        const title =
          typeof lesson.title === 'string' && lesson.title.trim()
            ? lesson.title.trim()
            : 'Visual artifact';
        const messageId = `board_${lesson.id}`;
        // The live model answers "draw an SVG" through teach_visual_blackboard.
        // Surface that lesson in the Obsidian conversation as a real artifact,
        // where every other generated SVG is displayed.
        setConversation((prev) => {
          if (prev.some((m) => m.id === messageId)) return prev;
          return [
            ...prev,
            {
              id: messageId,
              kind: 'assistant',
              text: title,
              title,
              svgMarkup: markup,
              at: Date.now(),
            },
          ];
        });
      }),
    );

    cleanups.push(
      window.geminiHUD.gemini.onAudioChunk((chunk) => {
        if (!['listening', 'speaking', 'thinking'].includes(statusRef.current)) return;
        if (
          !Number.isSafeInteger(chunk.sequence) ||
          chunk.sequence! <= lastAudioOutputSequence ||
          !Number.isFinite(chunk.receivedAtMs) ||
          Date.now() - chunk.receivedAtMs! > 1500 ||
          chunk.receivedAtMs! - Date.now() > 100
        )
          return;
        if (chunk.mimeType !== 'audio/pcm;rate=24000') return;
        lastAudioOutputSequence = chunk.sequence!;
        audioCtrl.playChunk(chunk.data);
      }),
    );

    cleanups.push(
      window.geminiHUD.gemini.onError((message) => {
        setExportNotice(message);
      }),
    );

    cleanups.push(
      window.geminiHUD.gemini.onInterrupted(() => {
        clearSpeech();
        audioCtrl.clearPlayback();
        // Barge-in: the user spoke over the assistant. If a workflow task is
        // running, pause it so the user's new instruction is not lost inside
        // the step that was mid-flight.
        const task = currentTaskRef.current;
        if (task && (task.status === 'running' || task.status === 'waiting_approval')) {
          void window.geminiHUD?.workflow.pauseCurrent().catch(() => undefined);
          setTaskInterrupted(true);
        }
      }),
    );

    cleanups.push(
      window.geminiHUD.gemini.onWakeWord(() => {
        void handleStartSession();
      }),
    );
    cleanups.push(
      window.geminiHUD.gemini.onAskGeminiPrompt?.((data) => {
        if (!data?.prompt) return;
        soundEngine.play('target_locked');
        const preview = data.prompt.slice(0, 40).replace(/\s+/g, ' ');
        setExportNotice(`Ask Gemini: "${preview}${data.prompt.length > 40 ? '...' : ''}"`);
        setTimeout(() => setExportNotice(null), 3500);
        if (window.geminiHUD?.gemini) {
          void window.geminiHUD.gemini.sendText(data.prompt);
        }
      }) ?? (() => {}),
    );

    // Autonomous workflow events
    cleanups.push(
      window.geminiHUD.workflow.onTaskUpdated((task) => {
        setCurrentTask(task);
        const completedCount = task.steps.filter((s) => s.status === 'completed').length;
        if (completedCount > prevCompletedStepsRef.current || task.status === 'completed') {
          soundEngine.play('step_complete');
        }
        prevCompletedStepsRef.current = completedCount;

        if (
          task.status === 'completed' ||
          task.status === 'partial' ||
          task.status === 'failed' ||
          task.status === 'cancelled'
        ) {
          setPendingApproval(null);
          setTaskInterrupted(false);
        }
      }),
    );

    cleanups.push(
      window.geminiHUD.workflow.onNeedsApproval((data) => {
        setPendingApproval(data);
        soundEngine.play('approval_needed');
      }),
    );

    // Telemetry, Bounding Boxes and Crosshairs
    cleanups.push(
      window.geminiHUD.telemetry.onCrosshairTarget((target) => {
        setCrosshair(target);
        soundEngine.play('target_locked');
        if (crosshairTimerRef.current) clearTimeout(crosshairTimerRef.current);
        crosshairTimerRef.current = setTimeout(() => {
          setCrosshair(null);
        }, 3000);
      }),
    );

    cleanups.push(
      window.geminiHUD.telemetry.onBoundingBoxTarget((target) => {
        setBoundingBox(target);
        soundEngine.play('target_locked');
        if (bboxTimerRef.current) clearTimeout(bboxTimerRef.current);
        bboxTimerRef.current = setTimeout(() => {
          setBoundingBox(null);
        }, 3500);
      }),
    );

    cleanups.push(
      window.geminiHUD.workflow.onEmergencyStop((data) => {
        soundEngine.play('emergency_stop');
        setExportNotice(`🛑 EMERGENCY STOP: ${data.reason}`);
        setTimeout(() => setExportNotice(null), 4000);
      }),
    );

    cleanups.push(
      window.geminiHUD.telemetry.onTelemetryUpdated((telem) => {
        setTelemetry(telem);
      }),
    );

    // Hardware telemetry polling
    const hwTimer = window.setInterval(async () => {
      if (window.geminiHUD?.telemetry?.getHardwareMetrics) {
        try {
          const hw = await window.geminiHUD.telemetry.getHardwareMetrics();
          setHardware(hw);
        } catch {
          // ignore
        }
      }
    }, 2500);
    cleanups.push(() => window.clearInterval(hwTimer));

    // Global Emergency Killswitch Keydown Handler: Ctrl+Alt+K or Escape x3
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        void handleEmergencyStop('Ctrl+Alt+K shortcut triggered');
        return;
      }

      if (e.key === 'Escape') {
        // In compact modes a single Escape cancels the live session.
        if (displayModeRef.current !== 'full') {
          if (
            statusRef.current === 'connecting' ||
            statusRef.current === 'listening' ||
            statusRef.current === 'speaking' ||
            statusRef.current === 'thinking'
          ) {
            e.preventDefault();
            handleStopSession();
            setDisplayMode('bar');
            escapeCountRef.current = 0;
            return;
          }
        }

        const now = Date.now();
        if (now - lastEscapeTimeRef.current < 800) {
          escapeCountRef.current += 1;
        } else {
          escapeCountRef.current = 1;
        }
        lastEscapeTimeRef.current = now;

        if (escapeCountRef.current >= 3) {
          escapeCountRef.current = 0;
          e.preventDefault();
          void handleEmergencyStop('Escape x3 emergency stop triggered');
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    cleanups.push(() => window.removeEventListener('keydown', handleKeyDown));

    const unlockAudio = () => {
      void soundEngine.unlock();
    };
    window.addEventListener('pointerdown', unlockAudio, { once: true });
    cleanups.push(() => window.removeEventListener('pointerdown', unlockAudio));

    return () => {
      captureEpoch++;
      sessionGenerationRef.current++;
      audioCtrl.onError = null;
      audioSender.reset();
      audioCtrl.stopCapture();
      audioCtrl.clearPlayback();
      soundEngine.close();
      if (crosshairTimerRef.current) clearTimeout(crosshairTimerRef.current);
      if (bboxTimerRef.current) clearTimeout(bboxTimerRef.current);
      cleanups.forEach((c) => c());
    };
  }, []);

  // Auto-expand to the console when an approval is required (once per approval).
  const lastApprovalKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingApproval) {
      lastApprovalKeyRef.current = null;
      return;
    }
    const key = `${pendingApproval.task.id}:${pendingApproval.step.id}`;
    if (lastApprovalKeyRef.current === key) return;
    lastApprovalKeyRef.current = key;
    setDisplayMode('console');
  }, [pendingApproval]);

  const handleCollapseToBar = () => setDisplayMode('bar');
  const handleCollapseToOrb = () => setDisplayMode('orb');
  const handleResumeTask = async () => {
    await window.geminiHUD?.workflow.resumeCurrent().catch(() => undefined);
    setTaskInterrupted(false);
  };
  const handleResumeCheckpoint = async (taskId: string) => {
    const ok = await window.geminiHUD?.workflow.resumeCheckpoint(taskId).catch(() => false);
    if (ok) {
      const task = await window.geminiHUD?.workflow.getCurrentTask().catch(() => null);
      if (task) setCurrentTask(task);
      setCheckpoints((prev) => prev.filter((cp) => cp.id !== taskId));
    }
  };
  const handleDiscardCheckpoint = async (taskId: string) => {
    await window.geminiHUD?.workflow.discardCheckpoint(taskId).catch(() => undefined);
    setCheckpoints((prev) => prev.filter((cp) => cp.id !== taskId));
  };

  const handleWakeWordChange = (enabled: boolean) => {
    setSettings((previous) => ({ ...previous, wakeWordEnabled: enabled }));
    void window.geminiHUD?.gemini.updateSettings({ wakeWordEnabled: enabled });
  };

  const handleSaveGeminiApiKey = async (
    apiKey: string,
  ): Promise<{ ok: boolean; message: string }> => {
    const trimmed = apiKey.trim();
    if (!trimmed) return { ok: false, message: 'Paste a Gemini API key first.' };
    if (!window.geminiHUD) return { ok: false, message: 'IGRIS settings are unavailable.' };
    try {
      handleStopSession();
      await window.geminiHUD.gemini.disconnect().catch(() => undefined);
      await window.geminiHUD.gemini.updateSettings({ apiKey: trimmed });
      setSettings(await window.geminiHUD.gemini.getSettings());
      return { ok: true, message: 'Key saved securely. Tap the orb to reconnect.' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, message: `Could not save the key: ${message}` };
    }
  };

  const handleStartSession = async () => {
    if (
      !window.geminiHUD ||
      ['connecting', 'listening', 'speaking', 'thinking'].includes(statusRef.current)
    )
      return;
    const generation = ++sessionGenerationRef.current;
    statusRef.current = 'connecting';
    setStatus('connecting');
    setExportNotice(null);
    try {
      await withTimeout(
        Promise.resolve(soundEngineRef.current?.unlock() ?? true),
        5_000,
        'Audio setup did not finish. Check the Windows output device and retry.',
      );
      if (generation !== sessionGenerationRef.current) return;
      const outputReady = await withTimeout(
        audioControllerRef.current?.unlock() ?? Promise.resolve(false),
        5_000,
        'Audio output did not become ready. Check the Windows output device and retry.',
      );
      if (generation !== sessionGenerationRef.current) return;
      if (!outputReady) {
        statusRef.current = 'idle';
        setStatus('idle');
        setExportNotice('Audio output unavailable. Check the Windows output device.');
        return;
      }
      const ok = await withTimeout(
        window.geminiHUD.gemini.connect(),
        10_000,
        'IGRIS could not start the Gemini connection. Check the API key and network, then retry.',
      );
      if (generation !== sessionGenerationRef.current) return;
      if (!ok) {
        statusRef.current = 'error';
        setStatus('error');
        setExportNotice('Could not connect to Gemini. Check your API key and network.');
      }
    } catch (error) {
      if (generation !== sessionGenerationRef.current) return;
      handleStopSession();
      setExportNotice(
        `Could not start voice: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const handleStopSession = () => {
    sessionGenerationRef.current++;
    audioControllerRef.current?.stopCapture();
    audioControllerRef.current?.clearPlayback();
    statusRef.current = 'idle';
    setStatus('idle');
    void window.geminiHUD?.gemini.disconnect().catch(() => {
      setExportNotice('Could not disconnect Gemini. Use the emergency stop shortcut.');
    });
  };

  const handleNewSession = async (): Promise<boolean> => {
    const bridge = window.geminiHUD;
    if (!bridge) return false;
    sessionGenerationRef.current++;
    audioControllerRef.current?.stopCapture();
    audioControllerRef.current?.clearPlayback();
    try {
      const ok = await bridge.gemini.resetConversation();
      if (!ok) {
        setExportNotice('Could not finish stopping the old session. Try again.');
        return false;
      }
      statusRef.current = 'idle';
      setStatus('idle');
      setConversation([]);
      setBlackboardLesson(null);
      setExportNotice(null);
      return true;
    } catch {
      setExportNotice('Could not reset the conversation.');
      return false;
    }
  };

  // Closing the floating window must end the voice session too: otherwise the
  // agent keeps listening and replying from the tray after the UI disappears.
  const handleClose = () => {
    handleStopSession();
    window.geminiHUD?.windowControl.close();
  };

  const handleSendText = async (text: string): Promise<boolean> => {
    if (!window.geminiHUD) return false;
    try {
      const accepted = await window.geminiHUD.gemini.sendText(text);
      if (!accepted) setExportNotice('Message not sent. Connect Gemini or retry when ready.');
      return accepted;
    } catch {
      setExportNotice('Message could not be sent. Retry when ready.');
      return false;
    }
  };

  const handleTogglePin = async () => {
    if (!window.geminiHUD) return;
    const pinned = await window.geminiHUD.windowControl.togglePin();
    setIsPinned(pinned);
    setExportNotice(pinned ? 'HUD Pinned Always-on-Top' : 'HUD Unpinned');
    setTimeout(() => setExportNotice(null), 2500);
  };

  const handleToggleMaximize = async () => {
    if (!window.geminiHUD) return;
    const max = await window.geminiHUD.windowControl.toggleMaximize();
    setIsMaximized(max);
  };

  const handleEmergencyStop = async (reason = 'Emergency killswitch activated') => {
    if (!window.geminiHUD) return;
    await window.geminiHUD.workflow.emergencyStop(reason);
    setExportNotice('🛑 EMERGENCY STOP ACTIVATED - ALL ACTIONS HALTED');
    setTimeout(() => setExportNotice(null), 4000);
  };

  const handlePauseWorkflow = async () => {
    if (!window.geminiHUD) return;
    await window.geminiHUD.workflow.pauseCurrent();
    setExportNotice('Autonomous workflow paused');
    setTimeout(() => setExportNotice(null), 2500);
  };

  const handleResumeWorkflow = async () => {
    if (!window.geminiHUD) return;
    await window.geminiHUD.workflow.resumeCurrent();
    setExportNotice('Autonomous workflow resumed');
    setTimeout(() => setExportNotice(null), 2500);
  };

  const handleExportSession = async () => {
    if (!window.geminiHUD) return;
    const res = await window.geminiHUD.session.exportNotes({
      conversation: conversation.filter((message) => !message.imageGallery),
      blackboard: blackboardLesson,
      activeTabTitle: activeTab?.title || activeTab?.url,
      currentTask,
    });
    if (res.ok) {
      setExportNotice('Audit dossier & notes saved to the IGRIS notes folder (.md & .html)');
    } else {
      setExportNotice('Export error: ' + (res.error || 'unknown'));
    }
    setTimeout(() => setExportNotice(null), 4000);
  };

  const handleApproveStep = async (taskId: string, stepId: string) => {
    if (!window.geminiHUD) return;
    setPendingApproval(null);
    await window.geminiHUD.workflow.approveStep(taskId, stepId);
    setExportNotice('Step Approved & Resumed');
    setTimeout(() => setExportNotice(null), 2500);
  };

  const handleRejectStep = async (taskId: string, stepId: string) => {
    if (!window.geminiHUD) return;
    setPendingApproval(null);
    await window.geminiHUD.workflow.rejectStep(taskId, stepId, 'Rejected by user');
    setExportNotice('Step Execution Denied');
    setTimeout(() => setExportNotice(null), 2500);
  };

  const handleScanDesktop = async () => {
    if (!window.geminiHUD) return;
    try {
      const shot = await window.geminiHUD.computer.captureScreen();
      // Push into vision
      await window.geminiHUD.gemini.sendFrame(shot.data);
      setExportNotice(`Desktop Scanned (${shot.width}x${shot.height}) → Gemini Vision`);
    } catch (err) {
      setExportNotice(`Capture error: ${(err as Error).message}`);
    }
    setTimeout(() => setExportNotice(null), 3000);
  };

  const handleShowWindows = async () => {
    if (!window.geminiHUD) return;
    try {
      const wins = await window.geminiHUD.apps.listWindows();
      const listSummary = wins
        .filter((w) => w.isVisible && w.title)
        .slice(0, 5)
        .map((w) => `• [${w.processName}] ${w.title}`)
        .join('\n');

      setConversation((prev) => [
        ...prev,
        {
          id: `sys_win_${Date.now()}`,
          kind: 'system',
          title: 'Active Desktop Windows',
          text: listSummary || 'No interactive top-level windows detected.',
          at: Date.now(),
        },
      ]);
    } catch (err) {
      setExportNotice(`Window discovery error: ${(err as Error).message}`);
      setTimeout(() => setExportNotice(null), 3000);
    }
  };

  const handleToggleSoundMute = () => {
    if (!soundEngineRef.current) return;
    const nextMuted = soundEngineRef.current.toggleMute();
    audioControllerRef.current?.setMuted(nextMuted);
    setSoundMuted(nextMuted);
    setSettings((prev) => ({ ...prev, soundEffectsEnabled: !nextMuted }));
    void window.geminiHUD?.gemini.updateSettings({ soundEffectsEnabled: !nextMuted });
    setExportNotice(nextMuted ? 'Acoustic telemetry muted' : 'Acoustic telemetry online');
    setTimeout(() => setExportNotice(null), 2500);
  };

  const handleSoundVolumeChange = (vol: number) => {
    if (!soundEngineRef.current) return;
    soundEngineRef.current.setVolume(vol);
    audioControllerRef.current?.setVolume(vol);
    setSoundVolume(vol);
    setSettings((prev) => ({ ...prev, soundVolume: vol }));
    void window.geminiHUD?.gemini.updateSettings({ soundVolume: vol });
  };

  const handleAutoApproveChange = (enabled: boolean) => {
    setSettings((prev) => ({ ...prev, autoApprove: enabled }));
    void window.geminiHUD?.gemini.updateSettings({ autoApprove: enabled });
  };

  const handleRefreshWindows = async () => {
    if (!window.geminiHUD) return;
    try {
      const wins = await window.geminiHUD.apps.listWindows();
      if (wins) setRunningWindows(wins);
    } catch {
      /* ignore */
    }
  };

  const handleFocusWindow = async (query: string | number, title?: string) => {
    if (!window.geminiHUD) return;
    try {
      await window.geminiHUD.apps.focusWindow(query);
      soundEngineRef.current?.play('target_locked');
      await handleRefreshWindows();
      setExportNotice(`Focused window: ${title || query}`);
      setTimeout(() => setExportNotice(null), 2500);
    } catch (err) {
      setExportNotice(`Focus error: ${(err as Error).message}`);
      setTimeout(() => setExportNotice(null), 3000);
    }
  };

  const handleStartAutonomousTask = async (goal: string) => {
    if (!window.geminiHUD) return;
    const task = await window.geminiHUD.workflow.createTask(goal);
    await window.geminiHUD.workflow.startTask(task.id);
    setCurrentTask(task);
    setExportNotice(`Pipeline Launched: ${goal}`);
    setTimeout(() => setExportNotice(null), 3000);
  };

  // Use mode transition hook for animated surface morphing
  const renderMode = useModeTransition(displayMode);
  const sendAdvancedText = (text: string) => {
    if (['listening', 'thinking', 'speaking'].includes(statusRef.current)) {
      handleSendText(text);
      return;
    }
    void handleStartSession();
    window.setTimeout(() => handleSendText(text), 2500);
  };

  if (renderMode === 'full') {
    return (
      <ObsidianHUD
        status={status}
        conversation={displayConversation}
        settings={settings}
        soundMuted={soundMuted}
        soundVolume={soundVolume}
        isPinned={isPinned}
        notice={exportNotice}
        onTogglePin={handleTogglePin}
        onMinimize={() => window.geminiHUD?.windowControl.minimize()}
        isMaximized={isMaximized}
        onToggleMaximize={handleToggleMaximize}
        onClose={handleClose}
        onStartSession={handleStartSession}
        onStopSession={handleStopSession}
        onNewSession={handleNewSession}
        onToggleSoundMute={handleToggleSoundMute}
        onSoundVolumeChange={handleSoundVolumeChange}
        onAutoApproveChange={handleAutoApproveChange}
        onWakeWordChange={handleWakeWordChange}
        onSaveApiKey={handleSaveGeminiApiKey}
        onCollapseToBar={handleCollapseToBar}
        onCollapseToOrb={handleCollapseToOrb}
        onOpenConsole={() => setDisplayMode('console')}
        onTestApiKey={async () => {
          await window.geminiHUD?.gemini.testApiKey('');
        }}
        onSendWithImage={async (text, base64) => {
          if (window.geminiHUD?.gemini) {
            await window.geminiHUD.gemini.sendFrame(base64);
            return handleSendText(text || 'Describe this image in detail.');
          }
          return false;
        }}
        onSummarizeScreen={async () => {
          if (window.geminiHUD?.computer) {
            const shot = await window.geminiHUD.computer.captureScreen();
            await window.geminiHUD.gemini?.sendFrame(shot.data);
            setExportNotice(`Desktop Scanned (${shot.width}x${shot.height}) → Gemini Vision`);
            window.geminiHUD.gemini?.sendText(
              'Summarize what is currently on my screen clearly and concisely.',
            );
          }
        }}
        onExportSession={handleExportSession}
        hardware={hardware ?? undefined}
        activeTab={activeTab}
        chromeConnected={chromeConnected}
        currentTask={currentTask}
        pendingApproval={pendingApproval}
        telemetry={telemetry ?? undefined}
      />
    );
  }

  if (renderMode === 'console') {
    return (
      <>
        <CompactHUD
          status={status}
          conversation={displayConversation}
          blackboardLesson={blackboardLesson}
          activeTab={activeTab}
          chromeConnected={chromeConnected}
          settings={settings}
          isPinned={isPinned}
          isMaximized={isMaximized}
          currentTask={currentTask}
          pendingApproval={pendingApproval}
          crosshair={crosshair}
          boundingBox={boundingBox}
          telemetry={telemetry}
          onTogglePin={handleTogglePin}
          onToggleMaximize={handleToggleMaximize}
          onMinimize={() => window.geminiHUD?.windowControl.minimize()}
          onClose={handleClose}
          onCollapseToBar={handleCollapseToBar}
          onCollapseToOrb={handleCollapseToOrb}
          onOpenEmber={() => setDisplayMode('advanced')}
          onStartSession={handleStartSession}
          onStopSession={handleStopSession}
          onSendText={handleSendText}
          onSelectSampleLesson={(sample) => setBlackboardLesson(sample)}
          onExportSession={handleExportSession}
          onSwitchTab={(tabId) => window.geminiHUD?.cdp.switchTab(tabId)}
          onLaunchChrome={() => window.geminiHUD?.cdp.launchChrome()}
          onApproveStep={handleApproveStep}
          onRejectStep={handleRejectStep}
          onScanDesktop={handleScanDesktop}
          onShowWindows={handleShowWindows}
          onStartAutonomousTask={handleStartAutonomousTask}
          onEmergencyStop={() => handleEmergencyStop('HUD emergency button pressed')}
          onPauseWorkflow={handlePauseWorkflow}
          onResumeWorkflow={handleResumeWorkflow}
          exportNotice={exportNotice}
          runningWindows={runningWindows}
          onFocusWindow={handleFocusWindow}
          onRefreshWindows={handleRefreshWindows}
          soundMuted={soundMuted}
          soundVolume={soundVolume}
          onToggleSoundMute={handleToggleSoundMute}
          onSoundVolumeChange={handleSoundVolumeChange}
          appearance={appearance}
          onAppearanceChange={setAppearance}
          onAutoApproveChange={handleAutoApproveChange}
          onWakeWordChange={handleWakeWordChange}
        />
        <ResizeHandles />
      </>
    );
  }

  if (renderMode === 'advanced') {
    return (
      <AdvancedConsole
        status={status}
        conversation={displayConversation}
        settings={settings}
        telemetry={telemetry}
        pinned={isPinned}
        chromeConnected={chromeConnected}
        notice={exportNotice}
        onAction={(action, payload) => {
          switch (action) {
            case 'return-normal':
              setDisplayMode('console');
              break;
            case 'toggle-pin':
              void handleTogglePin();
              break;
            case 'export-session':
              void handleExportSession();
              break;
            case 'close':
              handleClose();
              break;
            case 'start-session':
              void handleStartSession();
              break;
            case 'stop-session':
              handleStopSession();
              break;
            case 'send-text': {
              const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
              if (!text) break;
              sendAdvancedText(text);
              break;
            }
            case 'clean-downloads':
              void handleStartAutonomousTask(
                'Review the Downloads folder, identify duplicates and stale installers, and propose an organized cleanup. Do not delete or move files without explicit approval.',
              );
              break;
            case 'focus-session':
              void handleStartAutonomousTask(
                'Start a focused study session. Inspect the desktop and propose a distraction-reducing setup. Ask before changing windows or settings.',
              );
              break;
            case 'summarize-screen':
              void (async () => {
                if (!['listening', 'thinking', 'speaking'].includes(statusRef.current)) {
                  await handleStartSession();
                  await new Promise((resolve) => window.setTimeout(resolve, 2500));
                }
                await handleScanDesktop();
                sendAdvancedText(
                  'Summarize the current desktop screenshot I just shared. Give the key points and visible next actions.',
                );
              })();
              break;
            case 'explain-board': {
              const tex = typeof payload?.tex === 'string' ? payload.tex : '';
              if (tex)
                sendAdvancedText(`Explain this formula and give a concise worked example: ${tex}`);
              break;
            }
            case 'slide-board':
              void handleStartAutonomousTask(
                'Create a concise study slide deck about the current whiteboard topic. Ask before saving or overwriting files.',
              );
              break;
            case 'launch-browser':
              void window.geminiHUD?.cdp.launchChrome();
              break;
            case 'kill-switch':
              void handleEmergencyStop('Advanced console kill switch activated');
              break;
            case 'set-pin':
              if (payload?.value !== isPinned) void handleTogglePin();
              break;
            case 'set-wake-word':
              handleWakeWordChange(Boolean(payload?.value));
              break;
            case 'set-auto-approve':
              handleAutoApproveChange(Boolean(payload?.value));
              break;
            case 'set-sound':
              handleToggleSoundMute();
              break;
            case 'ask-all-models':
            case 'not-connected':
              setExportNotice(
                action === 'ask-all-models'
                  ? 'Multi-model dispatch is not connected yet.'
                  : `${String(payload?.feature || 'This integration')} is not connected.`,
              );
              window.setTimeout(() => setExportNotice(null), 3500);
              break;
            default:
              break;
          }
        }}
      />
    );
  }

  const isLive = ['connecting', 'listening', 'speaking', 'thinking'].includes(status);
  const statusLabel =
    status === 'closed' ? 'Idle' : status.charAt(0).toUpperCase() + status.slice(1);

  return (
    <div className={`agent-shell ember-ambient${isLive ? ' voice' : ''}`} data-mode={renderMode}>
      {renderMode === 'orb' ? (
        <div className="orbwrap glass app-drag-region">
          <button
            type="button"
            className="orb"
            aria-label="Open full HUD"
            onClick={() => setDisplayMode('full')}
          />
          <span className="odot" aria-hidden="true" />
        </div>
      ) : (
        <div className="bar glass app-drag-region">
          <button
            type="button"
            className="orb"
            aria-label="Open full HUD"
            onClick={() => setDisplayMode('full')}
          />
          <div className="info" role="status">
            <small>IGRIS · {statusLabel}</small>
            <div>{exportNotice || (isLive ? 'Escape to stop' : 'Ready to talk')}</div>
          </div>
          {taskInterrupted ? (
            <button
              type="button"
              className="ib"
              aria-label="Resume paused task"
              title="Resume paused task"
              onClick={handleResumeTask}
            >
              <HudIcon name="play" size={17} />
            </button>
          ) : null}
          <button
            type="button"
            className="mic"
            aria-label={isLive ? 'Stop session' : 'Start session'}
            onClick={isLive ? handleStopSession : handleStartSession}
          >
            <HudIcon name={isLive ? 'stop' : 'mic'} size={21} />
          </button>
          <button
            type="button"
            className="ib"
            aria-label="Open console"
            onClick={() => setDisplayMode('console')}
          >
            <HudIcon name="terminal" size={17} />
          </button>
          <button
            type="button"
            className="ib"
            aria-label="Collapse to orb"
            onClick={handleCollapseToOrb}
          >
            <HudIcon name="orbi" size={17} />
          </button>
          <button type="button" className="ib x" aria-label="Close" onClick={handleClose}>
            <HudIcon name="close" size={17} />
          </button>
        </div>
      )}
      {checkpoints.length > 0 ? (
        <div
          className="checkpoint-banner"
          style={{
            position: 'absolute',
            bottom: 8,
            left: 8,
            right: 8,
            padding: '8px 10px',
            borderRadius: 10,
            background: 'rgba(20, 20, 30, 0.85)',
            border: '1px solid rgba(255, 255, 255, 0.12)',
            color: '#fff',
            fontSize: 12,
            zIndex: 50,
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Resume a previous task?</div>
          {checkpoints.map((cp) => (
            <div
              key={cp.id}
              style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}
            >
              <span
                style={{
                  flex: 1,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {cp.goal}
              </span>
              <button type="button" onClick={() => handleResumeCheckpoint(cp.id)}>
                Resume
              </button>
              <button type="button" onClick={() => handleDiscardCheckpoint(cp.id)}>
                Dismiss
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * ObsidianHUD — Full-mode surface using the Obsidian Glass design.
 * Consumes real engine state via props; no demo logic.
 */

import {
  useState,
  useRef,
  useEffect,
  useCallback,
  useMemo,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type {
  ConversationMessage,
  HUDSettings,
  LiveHUDStatus,
  HardwareTelemetry,
  ChromeTabInfo,
  AgenticTask,
  WorkflowStep,
} from '../main/types.js';
import type {} from './types.js';
import type { ResizeEdge } from '../main/display-mode.js';
import { renderMarkdownToHtml, renderSvgArtifact } from './obsidian/markdown.js';
import { validateSvg } from './obsidian/svg-sanitize.js';
import { Scene3DArtifact } from './obsidian/Scene3DArtifact.js';
import {
  store,
  applyAccent,
  applyTranslucency,
  applyGlassIntensity,
  type ObSettings,
  type ObTask,
} from './obsidian/store.js';
import { LIVE_MODELS, GEMINI_4_MODELS, DEFAULT_VOICE, VOICES, DEFAULT_MODEL_ID } from '@gbl/shared';

const RESIZE_EDGES: ResizeEdge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

function VoicePreviewButton({ voice, enabled }: { voice: string; enabled: boolean }) {
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'error'>('idle');
  const generation = useRef(0);
  const context = useRef<AudioContext | null>(null);
  const release = useCallback(() => {
    generation.current++;
    const current = context.current;
    context.current = null;
    if (current) void current.close().catch(() => {});
  }, []);
  useEffect(() => () => release(), [release]);
  const play = async () => {
    if (state === 'loading' || state === 'playing') {
      release();
      setState('idle');
      return;
    }
    if (!enabled) return;
    release();
    const id = generation.current;
    setState('loading');
    try {
      const ctx = new AudioContext();
      context.current = ctx;
      await ctx.resume();
      const data = await window.geminiHUD.gemini.voicePreview(voice);
      if (generation.current !== id) return;
      if (typeof data !== 'string' || data.length > 1400000) throw new Error('Invalid sample');
      const raw = atob(data),
        bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      const buffer = await ctx.decodeAudioData(bytes.buffer);
      if (generation.current !== id) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.onended = () => {
        if (generation.current === id) {
          release();
          setState('idle');
        }
      };
      source.start();
      setState('playing');
    } catch {
      if (generation.current === id) {
        release();
        setState('error');
      }
    }
  };
  return (
    <button
      className="ob-btn"
      id="playVoicePreview"
      data-state={state}
      aria-busy={state === 'loading'}
      type="button"
      disabled={!enabled}
      onClick={() => void play()}
      aria-label={
        state === 'playing' || state === 'loading' ? 'Stop voice preview' : 'Play voice preview'
      }
      title={
        !enabled
          ? 'Stop live voice before previewing'
          : state === 'error'
            ? 'Sample unavailable; retry'
            : 'Listen to selected voice reference'
      }
      style={{ minWidth: '42px', flexShrink: 0, padding: '8px' }}
    >
      {state === 'playing' || state === 'loading' ? '■' : state === 'error' ? 'Retry' : '▶'}
    </button>
  );
}

type ViewerImage = { title: string; source: string; sourceUrl: string; dataUrl: string };

function safeRaster(value?: string, limit = 8 * 1024 * 1024): value is string {
  return (
    !!value &&
    value.length <= limit &&
    /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value)
  );
}
function safeWebUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password;
  } catch {
    return false;
  }
}
function safeGallery(msg: ConversationMessage): ViewerImage[] {
  return (msg.imageGallery ?? [])
    .filter((image) => safeWebUrl(image.sourceUrl) && safeRaster(image.dataUrl, 1024 * 1024))
    .slice(0, 3);
}
function latestViewer(
  conversation: ConversationMessage[],
  includeDiagrams: boolean,
): { id: string; images: ViewerImage[] } | null {
  for (let i = conversation.length - 1; i >= 0; i--) {
    const msg = conversation[i]!;
    const diagram = includeDiagrams && msg.svgMarkup ? validateSvg(msg.svgMarkup) : null;
    if (diagram)
      return {
        id: msg.id,
        images: [
          {
            title: msg.title || 'Vector illustration',
            source: '',
            sourceUrl: '',
            dataUrl: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(diagram.svg),
          },
        ],
      };
    const gallery = safeGallery(msg);
    if (gallery.length) return { id: msg.id, images: gallery };
    if (safeRaster(msg.imageUrl)) {
      const source = msg.sources?.find((s) => safeWebUrl(s.url));
      return {
        id: msg.id,
        images: [
          {
            title: msg.title || 'Image attachment',
            source: source?.title ?? '',
            sourceUrl: source?.url ?? '',
            dataUrl: msg.imageUrl,
          },
        ],
      };
    }
  }
  return null;
}

function PinnedImageViewer({ images }: { images: ViewerImage[] }) {
  const [selected, setSelected] = useState(0);
  const index = Math.min(selected, images.length - 1);
  const image = images[index]!;
  return (
    <aside className="ob-image-viewer" aria-label="Current image">
      <div className="ob-viewer-top">
        <span className="ob-viewer-count">
          {index + 1} / {images.length}
        </span>
        {images.length > 1 && (
          <div className="ob-viewer-nav">
            <button
              type="button"
              aria-label="Previous images"
              disabled={index === 0}
              onClick={() => setSelected((i) => Math.max(0, i - 1))}
            >
              ‹
            </button>
            <button
              type="button"
              aria-label="Next images"
              disabled={index === images.length - 1}
              onClick={() => setSelected((i) => Math.min(images.length - 1, i + 1))}
            >
              ›
            </button>
          </div>
        )}
      </div>
      <div className="ob-viewer-image">
        <img src={image.dataUrl} alt={image.title} draggable={false} />
      </div>
      <div className="ob-viewer-caption">
        <span>{image.title}</span>
      </div>
      {images.length > 1 && (
        <div className="ob-viewer-thumbnails" aria-label="Select image">
          {images.map((item, i) => (
            <button
              key={i}
              type="button"
              aria-label={'View image ' + (i + 1)}
              aria-pressed={i === index}
              onClick={() => setSelected(i)}
            >
              <img src={item.dataUrl} alt="" draggable={false} />
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}

const ACCENTS = {
  liquid: '#ffffff',
  copper: '#e8975a',
  cyan: '#5ac8e8',
  violet: '#b58ae8',
  jade: '#6ed88a',
  crimson: '#e86a5a',
};

const QUICK_ACTIONS = [
  { id: 'qaOps', icon: '<path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z"/>', label: 'Ops' },
  {
    id: 'qaAll',
    icon: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    label: 'Ask all models',
  },
  {
    id: 'qaScreen',
    icon: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.5"/>',
    label: 'Summarize screen',
  },
  {
    id: 'qaClean',
    icon: '<path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6l2.1 2.1m0-12.8l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
    label: 'Clean Display',
  },
  { id: 'qaNew', icon: '<path d="M12 5v14M5 12h14"/>', label: 'New Session' },
];

const NAV_VIEWS = [
  {
    view: 'dashboard',
    label: 'Home',
    icon: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="14" y="3.5" width="6.5" height="7" rx="2"/><rect x="3.5" y="14" width="7" height="6.5" rx="2"/><rect x="14" y="14" width="6.5" height="6.5" rx="2"/>',
  },
  {
    view: 'chat',
    label: 'Chat',
    icon: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  },
  { view: 'ops', label: 'Ops', icon: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>' },
  {
    view: 'skills',
    label: 'Skills',
    icon: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
  },
  {
    view: 'tasks',
    label: 'Tasks',
    icon: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3"/>',
  },
  {
    view: 'history',
    label: 'History',
    icon: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v4.5l3 2"/>',
  },
];

const SETTINGS_NAV_ICON =
  '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>';

const MODEL_TAGS: Record<string, string> = {
  'gemini-4-hydrogen': 'FAST · G4',
  'gemini-4-neon': 'PRO · G4',
  'gemini-4-carbon': 'MAX · G4',
  'gemini-4-argon': 'LITE · G4',
  'gemini-3.8-live': 'LIVE VOICE',
  'gemini-3.8-live-extended-thinking': 'LIVE THINK',
};
const HUD_MODELS = [...GEMINI_4_MODELS, ...LIVE_MODELS];

interface Props {
  status: LiveHUDStatus;
  conversation: ConversationMessage[];
  settings: HUDSettings;
  soundMuted: boolean;
  soundVolume: number;
  isPinned: boolean;
  notice: string | null;
  onTogglePin: () => void;
  onMinimize: () => void;
  isMaximized?: boolean;
  onToggleMaximize?: () => void;
  onClose: () => void;
  onStartSession: () => void;
  onStopSession: () => void;
  onNewSession?: () => Promise<boolean>;
  onToggleSoundMute: () => void;
  onSoundVolumeChange: (vol: number) => void;
  onAutoApproveChange: (enabled: boolean) => void;
  onWakeWordChange: (enabled: boolean) => void;
  onSaveApiKey: (apiKey: string) => Promise<{ ok: boolean; message: string }>;
  onCollapseToBar: () => void;
  onCollapseToOrb: () => void;
  onOpenConsole: () => void;
  onTestApiKey?: () => Promise<void>;
  onSendWithImage?: (text: string, base64: string) => boolean | Promise<boolean>;
  onSummarizeScreen?: () => Promise<void>;
  onExportSession?: () => Promise<void>;
  hardware?: HardwareTelemetry | null;
  activeTab?: ChromeTabInfo | null;
  chromeConnected?: boolean;
  currentTask?: AgenticTask | null;
  pendingApproval?: { task: AgenticTask; step: WorkflowStep } | null;
  telemetry?: { active: boolean; workflowActive: boolean } | null;
}

export function ObsidianHUD(props: Props) {
  const {
    status,
    conversation,
    settings,
    soundMuted,
    soundVolume,
    isPinned,
    notice,
    onTogglePin,
    onMinimize,
    onClose,
    onStartSession,
    onStopSession,
    onAutoApproveChange,
    onWakeWordChange,
    onTestApiKey,
    onSendWithImage,
    onSummarizeScreen,
    hardware,
  } = props;

  // Local UI state
  const [view, setView] = useState<'chat' | 'dashboard' | 'ops' | 'skills' | 'tasks' | 'history'>(
    'chat',
  );
  const sidebarOpen = view !== 'chat';
  const [activeSceneId, setActiveSceneId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [billingStatus, setBillingStatus] = useState<{
    configured: boolean;
    authorizing: boolean;
    strict: boolean;
    planner: string;
  } | null>(null);
  const [billingBusy, setBillingBusy] = useState(false);
  useEffect(() => {
    if (!settingsOpen) return;
    let active = true;
    void window.geminiHUD?.gemini
      ?.billingStatus?.()
      .then((result) => {
        if (active) setBillingStatus(result);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [settingsOpen]);
  const [attachedImage, setAttachedImage] = useState<{
    mime: string;
    base64: string;
    url: string;
    name: string;
  } | null>(null);
  const [tasks, setTasks] = useState<ObTask[]>([]);
  const [draftSettings, setDraftSettings] = useState<ObSettings>(store.getSettings());
  const [draftApiKey, setDraftApiKey] = useState('');
  const [draftCustomModel, setDraftCustomModel] = useState('');
  const [draftWakePhrase, setDraftWakePhrase] = useState('hey igris');
  const [draftSysPrompt, setDraftSysPrompt] = useState('');
  const [draftVoice, setDraftVoice] = useState('');
  const [draftRate, setDraftRate] = useState(1.0);
  const [draftPitch, setDraftPitch] = useState(1.0);
  const [draftTemp, setDraftTemp] = useState(0.7);
  const [draftMaxTok, setDraftMaxTok] = useState(2048);
  const [draftOpacity, setDraftOpacity] = useState(1);
  const [draftTranslucency, setDraftTranslucency] = useState(
    () => store.getSettings().translucency,
  );
  const [draftGlassIntensity, setDraftGlassIntensity] = useState(
    () => store.getSettings().glassIntensity,
  );
  const [draftFontSize, setDraftFontSize] = useState(14);
  const [batteryLevel, setBatteryLevel] = useState<string>('—');

  // Voice state derived from engine status
  const voiceState = useMemo(() => {
    switch (status) {
      case 'listening':
        return 'listening';
      case 'thinking':
        return 'thinking';
      case 'speaking':
        return 'speaking';
      case 'error':
        return 'error';
      case 'connecting':
        return 'connecting';
      default:
        return 'idle';
    }
  }, [status]);

  // Initialize local stores
  useEffect(() => {
    setTasks(store.getTasks());
    store.clearSessions();
  }, []);

  // Sync accent & translucency from store
  useEffect(() => {
    const s = store.getSettings();
    applyAccent(s.accent);
    applyTranslucency(s.translucency);
    applyGlassIntensity(s.glassIntensity);
    setDraftGlassIntensity(s.glassIntensity);
    setDraftOpacity(s.opacity);
    setDraftTranslucency(s.translucency);
    setDraftFontSize(s.fontSize);
    document.documentElement.style.setProperty('--fs', s.fontSize + 'px');
    document
      .querySelector('.obsidian-shell .ob-win')
      ?.setAttribute('style', `opacity:${s.opacity}`);
    if (s.modelId && window.geminiHUD?.gemini) {
      void window.geminiHUD.gemini.updateSettings({ modelId: s.modelId });
    }
  }, []);

  // Battery level polling
  useEffect(() => {
    let cancelled = false;
    const updateBattery = async () => {
      try {
        const nav = navigator as any;
        if (nav.getBattery) {
          const b = await nav.getBattery();
          if (!cancelled) {
            setBatteryLevel(Math.round(b.level * 100) + '%' + (b.charging ? ' ⚡' : ''));
          }
        }
      } catch {
        if (!cancelled) setBatteryLevel('—');
      }
    };
    updateBattery();
    const timer = window.setInterval(updateBattery, 30000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  // Persist window opacity/translucency/font-size live preview
  const applyLivePreview = useCallback(() => {
    const win = document.querySelector('.obsidian-shell .ob-win') as HTMLElement;
    if (win) win.style.opacity = String(draftOpacity);
    applyTranslucency(draftTranslucency);
    applyGlassIntensity(draftGlassIntensity);
    document.documentElement.style.setProperty('--fs', draftFontSize + 'px');
  }, [draftOpacity, draftTranslucency, draftGlassIntensity, draftFontSize]);

  useEffect(() => {
    applyLivePreview();
  }, [applyLivePreview]);

  // Toast helper
  const toastRef = useRef<HTMLDivElement>(null);
  const showToast = useCallback((msg: string, type = '') => {
    const container = toastRef.current;
    if (!container) return;
    const t = document.createElement('div');
    t.className = `ob-toast ${type}`;
    t.textContent = msg;
    container.appendChild(t);
    setTimeout(() => {
      t.classList.add('out');
      setTimeout(() => t.remove(), 400);
    }, 3200);
  }, []);

  // Artifact cards are rendered from sanitized HTML, so their actions are
  // delegated here instead of inline onclick attributes (which broke on quotes
  // and duplicated toast plumbing).
  const handleArtifactAction = useCallback(
    async (event: ReactMouseEvent<HTMLDivElement>) => {
      const trigger = (event.target as HTMLElement).closest<HTMLElement>('[data-ob-act]');
      if (!trigger) return;
      const card = trigger.closest<HTMLElement>('.ob-svg-card, .ob-code-card');
      if (!card) return;
      const action = trigger.dataset.obAct;

      if (action === 'toggle-code') {
        const code = card.querySelector<HTMLElement>('.ob-svg-code');
        if (!code) return;
        const open = code.classList.toggle('open');
        trigger.textContent = open ? 'HIDE CODE' : '</> CODE';
        return;
      }

      const svg = card.querySelector<SVGSVGElement>('.ob-svg-stage svg');
      const text = svg
        ? new XMLSerializer().serializeToString(svg)
        : (card.querySelector('code')?.textContent ?? '');
      if (!text) return;

      if (action === 'download' && svg) {
        const content = `<?xml version="1.0" encoding="UTF-8"?>\n${text}`;
        try {
          const bridge = window.geminiHUD?.artifacts;
          if (bridge) {
            const result = await bridge.save({ content, suggestedName: 'igris-art.svg' });
            if (result.ok) showToast('SVG saved', 'ok');
            else if (!result.canceled) showToast('Save failed', 'err');
            return;
          }

          // Browser-dev fallback when the Electron bridge is unavailable.
          const blob = new Blob([content], { type: 'image/svg+xml' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = 'igris-art.svg';
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
          a.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 5000);
          showToast('SVG downloaded', 'ok');
        } catch {
          showToast('Save failed', 'err');
        }
        return;
      }

      if (action === 'copy') {
        const copy: Promise<unknown> = window.geminiHUD?.clipboard?.writeText
          ? window.geminiHUD.clipboard.writeText(text)
          : navigator.clipboard.writeText(text);
        copy.then(
          () => showToast('Copied', 'ok'),
          () => showToast('Copy failed', 'err'),
        );
      }
    },
    [showToast],
  );

  // Status text mapping
  const statusText = useMemo(() => {
    switch (status) {
      case 'connecting':
        return 'CONNECTING';
      case 'listening':
        return 'LISTENING';
      case 'thinking':
        return 'THINKING';
      case 'speaking':
        return 'SPEAKING';
      case 'error':
        return 'ERROR';
      case 'closed':
        return 'CLOSED';
      default:
        return 'IDLE';
    }
  }, [status]);

  // Handlers
  const handleSend = useCallback(async () => {
    const text = (promptInputRef.current?.value || '').trim();
    if (!text && !attachedImage) return;
    if (['connecting', 'thinking', 'speaking'].includes(status)) {
      showToast('IGRIS is busy…');
      return;
    }
    try {
      if (
        !attachedImage &&
        /^(?:(?:hey |please )?open (?:google )?chrome|launch chrome)[.!]?$/i.test(text)
      ) {
        const result = await window.geminiHUD.cdp.launchChrome();
        showToast(result.message, result.ok ? 'ok' : 'err');
        if (result.ok && promptInputRef.current?.value.trim() === text)
          promptInputRef.current.value = '';
        return;
      }
      const accepted =
        attachedImage && onSendWithImage
          ? await onSendWithImage(text, attachedImage.base64)
          : await window.geminiHUD?.gemini.sendText(text);
      if (!accepted) {
        showToast('Message not sent. Connect Gemini or retry.', 'err');
        return;
      }
      if (promptInputRef.current?.value.trim() === text) promptInputRef.current.value = '';
      setAttachedImage(null);
    } catch {
      showToast('Message could not be sent. Retry when ready.', 'err');
    }
  }, [attachedImage, status, onSendWithImage, showToast]);

  const handleAttach = useCallback(
    (file: File) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (typeof result !== 'string') return;
        const parts = result.split(',');
        const base64 = parts[1] ?? '';
        setAttachedImage({ mime: file.type, base64, url: result, name: file.name });
        if (!store.getSettings().vision) {
          store.setSettings({ vision: true });
        }
        showToast('Image attached — vision ready', 'ok');
      };
      reader.readAsDataURL(file);
    },
    [showToast],
  );

  const clearAttach = useCallback(() => setAttachedImage(null), []);

  const handleFileInput = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      if (e.target.files?.[0]) handleAttach(e.target.files[0]);
      e.target.value = '';
    },
    [handleAttach],
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
      if (file) {
        handleAttach(file);
        e.preventDefault();
      }
    },
    [handleAttach],
  );

  const newSessionPending = useRef(false);

  // Quick actions
  const handleQuickAction = useCallback(
    async (id: string) => {
      switch (id) {
        case 'qaOps':
          setView('ops');
          break;
        case 'qaClean':
        case 'qaNew':
          {
            if (newSessionPending.current) break;
            if (!props.onNewSession) {
              showToast('Session reset unavailable', 'err');
              break;
            }
            newSessionPending.current = true;
            try {
              if (await props.onNewSession()) {
                store.clearSessions();
                setAttachedImage(null);
                if (promptInputRef.current) promptInputRef.current.value = '';
                setView('chat');
                showToast('New session started', 'ok');
              } else showToast('Session reset failed', 'err');
            } catch {
              showToast('Session reset failed', 'err');
            } finally {
              newSessionPending.current = false;
            }
          }
          break;
        case 'qaScreen':
          if (onSummarizeScreen) {
            setView('chat');
            await onSummarizeScreen();
          }
          break;
        case 'qaAll':
          setView('chat');
          await handleAskAllModels();
          break;
      }
    },
    [onSummarizeScreen, showToast, props.onNewSession, conversation],
  );

  const handleAskAllModels = useCallback(async () => {
    const q =
      (promptInputRef.current?.value || '').trim() ||
      [...conversation].reverse().find((m) => m.kind === 'user')?.text;
    if (!q) {
      showToast('Type a question first');
      return;
    }
    if (!(settings.apiKeyConfigured ?? Boolean(settings.apiKey))) {
      showToast('Set your API key first', 'err');
      return;
    }

    showToast('Multi-model dispatch uses the single live model with perspective prompting', 'ok');
    if (promptInputRef.current) promptInputRef.current.value = '';
    if (window.geminiHUD?.gemini) {
      await window.geminiHUD.gemini.sendText(
        `Answer from multiple expert perspectives:\n${q}\n\nProvide a structured comparison.`,
      );
    }
  }, [conversation, settings.apiKey, settings.apiKeyConfigured, showToast]);

  // Sidebar nav
  const handleNavClick = useCallback(
    (v: string) => {
      if (v === 'settings') {
        openSettings();
        return;
      }
      if (v === 'vision') {
        const next = !store.getSettings().vision;
        store.setSettings({ vision: next });
        showToast('Vision ' + (next ? 'on demand' : 'off'));
        fileInputRef.current?.click();
        return;
      }
      setView(v as typeof view);
    },
    [showToast],
  );

  // Window controls
  const handleMinimize = useCallback(() => {
    onMinimize();
  }, [onMinimize]);

  const handleClose = useCallback(() => {
    store.clearSessions();
    setAttachedImage(null);
    onClose();
  }, [onClose]);

  const handlePin = useCallback(async () => {
    await onTogglePin();
  }, [onTogglePin]);

  const handleSidebarToggle = useCallback(
    () => setView((v) => (v === 'chat' ? 'dashboard' : 'chat')),
    [],
  );

  // Settings modal
  const openSettings = useCallback(() => {
    setDraftApiKey('');
    setDraftCustomModel(settings.modelId || store.getSettings().modelId || DEFAULT_MODEL_ID);
    setDraftWakePhrase('hey igris');
    setDraftSysPrompt('');
    setDraftVoice(settings.voice || DEFAULT_VOICE);
    setDraftRate(1.0);
    setDraftPitch(1.0);
    setDraftTemp(0.7);
    setDraftMaxTok(2048);
    setDraftOpacity(store.getSettings().opacity);
    setDraftTranslucency(store.getSettings().translucency);
    setDraftGlassIntensity(store.getSettings().glassIntensity);
    setDraftFontSize(store.getSettings().fontSize);
    setDraftSettings(store.getSettings());
    setSettingsOpen(true);
  }, [settings]);

  const closeSettings = useCallback(
    (save = false) => {
      if (save) {
        const chosenModel =
          draftCustomModel.trim() || store.getSettings().modelId || settings.modelId;
        const nextSettings: Partial<ObSettings> = {
          modelId: chosenModel,
          accent: draftSettings.accent,
          opacity: draftOpacity,
          translucency: draftTranslucency,
          glassIntensity: draftGlassIntensity,
          fontSize: draftFontSize,
          vision: store.getSettings().vision,
          askFirst: store.getSettings().askFirst,
          pinned: isPinned,
        };
        store.setSettings(nextSettings);
        applyAccent(draftSettings.accent);
        applyTranslucency(draftTranslucency);
        applyLivePreview();

        if (window.geminiHUD?.gemini) {
          window.geminiHUD.gemini.updateSettings({
            apiKey: draftApiKey.trim(),
            modelId: chosenModel,
            voice: draftVoice || DEFAULT_VOICE,
            wakeWordEnabled: draftSettings.wakeWordEnabled ?? settings.wakeWordEnabled,
            soundEffectsEnabled: !soundMuted,
            soundVolume: soundVolume,
          });
        }
        showToast('Configuration saved', 'ok');
      } else {
        // Rollback live preview to saved settings
        const saved = store.getSettings();
        setDraftOpacity(saved.opacity);
        setDraftTranslucency(saved.translucency);
        setDraftGlassIntensity(saved.glassIntensity);
        setDraftFontSize(saved.fontSize);
        setDraftSettings(saved);
        applyAccent(saved.accent);
        applyTranslucency(saved.translucency);
        applyGlassIntensity(saved.glassIntensity);
      }
      setDraftApiKey('');
      setSettingsOpen(false);
    },
    [
      draftSettings,
      draftApiKey,
      draftCustomModel,
      draftVoice,
      draftOpacity,
      draftTranslucency,
      draftGlassIntensity,
      draftFontSize,
      isPinned,
      soundMuted,
      soundVolume,
      settings,
      applyLivePreview,
      showToast,
    ],
  );

  const testApiKey = useCallback(async () => {
    const key = draftApiKey.trim();
    if (!key && !settings.apiKeyConfigured) {
      showToast('Paste a key first', 'err');
      return;
    }
    showToast('Testing key…');
    try {
      if (window.geminiHUD?.gemini?.testApiKey) {
        const res = await window.geminiHUD.gemini.testApiKey(key);
        if (!res.ok) throw new Error(res.error || 'Key check failed');
        showToast('✓ Key valid — ' + res.count + ' models available', 'ok');
      } else if (onTestApiKey) {
        await onTestApiKey();
        showToast('✓ Key valid', 'ok');
      } else {
        throw new Error('Secure provider connection unavailable.');
      }
    } catch (e) {
      showToast('Key test failed: ' + (e as Error).message, 'err');
    }
  }, [draftApiKey, settings.apiKeyConfigured, onTestApiKey, showToast]);

  const changeBillingAuthorization = useCallback(
    async (forget: boolean) => {
      if (billingBusy) return;
      setBillingBusy(true);
      try {
        const bridge = window.geminiHUD?.gemini;
        const result = forget
          ? await bridge?.forgetBilling?.()
          : await bridge?.authorizeBilling?.();
        if (!result?.ok) throw new Error(result?.error || 'Google authorization unavailable.');
        showToast(
          forget
            ? 'Local Google authorization removed.'
            : 'Google authorized. Test your Gemini key to verify free-only billing.',
          'ok',
        );
      } catch (error) {
        showToast((error as Error).message, 'err');
      } finally {
        try {
          setBillingStatus(await window.geminiHUD.gemini.billingStatus());
        } catch {}
        setBillingBusy(false);
      }
    },
    [billingBusy, showToast],
  );

  // Task handlers
  const addTask = useCallback(
    (text: string) => {
      const t = text.trim();
      if (!t) return;
      store.addTask(t);
      setTasks(store.getTasks());
      showToast('Task added', 'ok');
    },
    [showToast],
  );

  const toggleTask = useCallback((i: number) => {
    store.toggleTask(i);
    setTasks(store.getTasks());
  }, []);

  const deleteTask = useCallback((i: number) => {
    store.deleteTask(i);
    setTasks(store.getTasks());
  }, []);

  const planTasks = useCallback(() => {
    const list = tasks.length
      ? tasks.map((t, i) => `${i + 1}. [${t.done ? 'x' : ' '}] ${t.text}`).join('\n')
      : '(no tasks queued yet)';
    if (window.geminiHUD?.gemini) {
      window.geminiHUD.gemini.sendText(
        'Here is my current task list:\n' +
          list +
          '\n\nBuild me a prioritized, time-blocked plan for today. Be concise, structured and motivating.',
      );
    }
  }, [tasks]);

  // Hardware telemetry is passed via props; we just render it

  // Skills
  const handleSkillClick = useCallback(
    (idx: number) => {
      const prompt = SKILL_PROMPTS[idx];
      if (!prompt) return;
      setView('chat');
      if (prompt === '__SCREEN__' && onSummarizeScreen) {
        onSummarizeScreen();
        return;
      }
      if (prompt === '__CLIPBOARD__') {
        if (window.geminiHUD?.clipboard) {
          window.geminiHUD.clipboard
            .readText()
            .then((t) => {
              if (window.geminiHUD?.gemini) {
                window.geminiHUD.gemini.sendText(
                  'Explain and summarize this text from my clipboard:\n\n' + t.slice(0, 4000),
                );
              }
            })
            .catch(() => showToast('Clipboard access denied', 'err'));
        }
        return;
      }
      if (window.geminiHUD?.gemini) {
        window.geminiHUD.gemini.sendText(prompt);
      }
    },
    [onSummarizeScreen, showToast],
  );

  // Render helpers
  const currentImage = useMemo(
    () => latestViewer(conversation, !!props.isMaximized),
    [conversation, props.isMaximized],
  );
  const splitView = !!props.isMaximized && !!currentImage;
  const renderMessage = (msg: ConversationMessage) => {
    // Tool calls are a quiet trace, not chat content. In particular, never
    // surface the raw argument blob: it is internal engine data and it used to
    // appear as escaped JSON inside the conversation.
    if (msg.kind === 'tool') {
      if (msg.status === 'running') return null;
      return (
        <div key={msg.id} className="ob-tool" data-status={msg.status || 'ok'}>
          <span className="ob-tool-dot" aria-hidden="true" />
          <span className="ob-tool-name">{msg.title || msg.name || 'Tool action'}</span>
          {msg.status === 'error' && msg.detail ? (
            <span className="ob-tool-detail">{msg.detail}</span>
          ) : null}
        </div>
      );
    }

    const isUser = msg.kind === 'user';
    const isSys = msg.kind === 'system';
    const roleClass = isUser ? 'user' : isSys ? 'sys' : 'ai';
    const who = isUser
      ? msg.captionState === 'pending'
        ? 'YOU · TRANSCRIBING'
        : msg.captionState === 'unavailable'
          ? 'YOU · CAPTION UNAVAILABLE'
          : msg.captionState === 'complete'
            ? 'YOU · SPEECH CAPTION'
            : 'YOU'
      : isSys
        ? 'SYSTEM'
        : 'IGRIS';
    const time = new Date(msg.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const html = renderMarkdownToHtml(msg.text || '');
    // Blackboard lessons and other tool-produced SVGs arrive as raw markup;
    // renderSvgArtifact sanitizes before anything touches the DOM.
    const artifact = msg.svgMarkup ? renderSvgArtifact(msg.svgMarkup) : null;
    return (
      <div key={msg.id} className={`ob-msg ${roleClass}`}>
        <div className="ob-msg-head">
          <span className="ob-who">{who}</span>
          <span className="ob-time">{time}</span>
        </div>
        {(msg.text || '').trim() ? (
          <div className="ob-msg-body" dangerouslySetInnerHTML={{ __html: html }} />
        ) : null}
        {msg.scene3d && (
          <Scene3DArtifact
            scene={msg.scene3d}
            active={view === 'chat' && activeSceneId === msg.id}
            onToggle={() => setActiveSceneId((id) => (id === msg.id ? null : msg.id))}
          />
        )}
        {artifact && splitView ? null : artifact ? (
          <div className="ob-msg-artifact" dangerouslySetInnerHTML={{ __html: artifact }} />
        ) : msg.svgMarkup ? (
          <div className="ob-msg-artifact ob-svg-rejected">[invalid SVG removed]</div>
        ) : null}
        {msg.detail ? <div className="ob-msg-meta">{msg.detail}</div> : null}
      </div>
    );
  };

  // Refs
  const promptInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll
  useEffect(() => {
    const chat = chatEndRef.current?.closest('.ob-chat');
    if (chat && typeof chat.scrollTo === 'function') {
      const latest = conversation.at(-1);
      chat.scrollTo({
        top: chat.scrollHeight,
        behavior: latest?.spoken || latest?.captionState === 'pending' ? 'instant' : 'smooth',
      });
    }
  }, [conversation, splitView, currentImage]);

  // Typing indicator when status is thinking
  const showTyping = status === 'thinking' && conversation.length > 0;

  const startResize = (edge: ResizeEdge) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    window.hudWindow?.beginGesture({ kind: 'resize', edge });
  };
  const endResize = () => window.hudWindow?.endGesture();

  return (
    <div className="obsidian-shell">
      <div className="ob-rz" hidden={!!props.isMaximized} aria-hidden="true">
        {RESIZE_EDGES.map((edge) => (
          <div
            key={edge}
            className={`ob-rz-h ob-rz-${edge}`}
            data-dir={edge}
            onPointerDown={startResize(edge)}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onLostPointerCapture={endResize}
          />
        ))}
      </div>

      <div
        className={`ob-win ${props.isMaximized ? 'ob-maximized' : ''} ${isPinned ? 'pinned' : ''} ${!sidebarOpen ? 'no-side' : ''}`}
        data-voice={voiceState}
      >
        <header className="ob-header" id="titlebar">
          <div className="ob-brand">
            <div className="ob-brand-orb" />
            <div>
              <div className="ob-logo">IGRIS</div>
              <div className={`ob-status st-${statusText.toLowerCase()}`} id="statusWrap">
                <i />
                <span id="statusText">{statusText}</span>
              </div>
            </div>
          </div>

          <div className="ob-win-controls">
            <button
              className={`ob-wc ${sidebarOpen ? 'active' : ''}`}
              id="wcSide"
              onClick={handleSidebarToggle}
              title={sidebarOpen ? 'Return to chat' : 'Open dashboard'}
              aria-label="Toggle dashboard"
              aria-expanded={sidebarOpen}
              aria-controls="view-dashboard"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.55"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
                <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
                <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
                <rect x="13.5" y="13.5" width="7" height="7" rx="2" />
              </svg>
            </button>
            <button
              className={`ob-wc ${isPinned ? 'active' : ''}`}
              id="wcPin"
              onClick={handlePin}
              title="Pin on top"
              aria-label="Pin on top"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.55"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 17v5" />
                <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
              </svg>
            </button>
            <button
              className="ob-wc"
              id="wcMin"
              onClick={handleMinimize}
              title="Minimize"
              aria-label="Minimize"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              >
                <path d="M5 12h14" />
              </svg>
            </button>
            <button
              className="ob-wc"
              id="wcMax"
              onClick={props.onToggleMaximize}
              title={props.isMaximized ? 'Restore floating window' : 'Maximize window'}
              aria-label={props.isMaximized ? 'Restore floating window' : 'Maximize window'}
              aria-pressed={!!props.isMaximized}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
              >
                {props.isMaximized ? (
                  <>
                    <path d="M8 5h11v11" />
                    <rect x="5" y="8" width="11" height="11" rx="1" />
                  </>
                ) : (
                  <rect x="5" y="5" width="14" height="14" rx="1" />
                )}
              </svg>
            </button>
            <button
              className="ob-wc"
              id="wcSettings"
              onClick={openSettings}
              title="Settings"
              aria-label="Settings"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.55"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </button>
            <button
              className="ob-wc"
              id="wcClose"
              onClick={handleClose}
              title="Close"
              aria-label="Close"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              >
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
        </header>

        <div className="ob-content">
          <aside
            className="ob-sidebar"
            id="sidebar"
            inert={!sidebarOpen}
            aria-hidden={!sidebarOpen}
          >
            {NAV_VIEWS.map((n) => (
              <button
                key={n.view}
                className={`ob-nav-btn ${view === n.view ? 'active' : ''}`}
                data-view={n.view}
                data-label={n.label}
                onClick={() => handleNavClick(n.view)}
                title={n.label}
                aria-label={n.label}
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  dangerouslySetInnerHTML={{ __html: n.icon }}
                />
              </button>
            ))}
            <div className="ob-nav-spacer" />
            <button
              className="ob-nav-btn"
              id="navSettings"
              onClick={openSettings}
              title="Settings"
              aria-label="Settings"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                dangerouslySetInnerHTML={{ __html: SETTINGS_NAV_ICON }}
              />
            </button>
          </aside>

          <main className="ob-main">
            <section className="ob-views" id="views">
              {/* CHAT */}
              <div
                className={`ob-view ${view === 'chat' ? 'active' : ''} ${splitView ? 'ob-split-chat' : currentImage ? 'ob-pinned-chat' : ''}`}
                id="view-chat"
              >
                <div
                  className="ob-chat"
                  id="chat"
                  onPaste={handlePaste}
                  onClick={handleArtifactAction}
                >
                  {conversation.length === 0 ? (
                    <div className="ob-empty-state" id="emptyState">
                      CONVERSATION · WAITING FOR SESSION
                      <div className="sub">CLICK THE ORB OR TYPE BELOW TO BEGIN</div>
                    </div>
                  ) : (
                    conversation.map(renderMessage)
                  )}
                  {showTyping && (
                    <div className="ob-msg ai" id="typingMsg">
                      <div className="ob-msg-head">
                        <span className="ob-who">IGRIS</span>
                      </div>
                      <div className="ob-msg-body">
                        <span className="ob-typing">
                          <i />
                          <i />
                          <i />
                        </span>
                      </div>
                    </div>
                  )}
                  <div ref={chatEndRef} />
                </div>

                <div className="ob-composer">
                  <div
                    className={`ob-attach-preview ${attachedImage ? 'show' : ''}`}
                    id="attachPreview"
                  >
                    {attachedImage && (
                      <div className="ob-attach-chip">
                        <img src={attachedImage.url} alt={attachedImage.name} />
                        <span>{attachedImage.name}</span>
                        <button onClick={clearAttach}>✕</button>
                      </div>
                    )}
                  </div>
                  <div className="ob-input-row">
                    <div className="ob-input-wrap">
                      <button
                        id="attachBtn"
                        onClick={() => fileInputRef.current?.click()}
                        title="Attach image (vision)"
                        aria-label="Attach image (vision)"
                      >
                        <svg
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.6"
                        >
                          <rect x="3" y="4" width="18" height="12" rx="2" />
                          <path d="M9 20h6" />
                        </svg>
                      </button>
                      <input
                        ref={promptInputRef}
                        id="prompt"
                        autoComplete="off"
                        placeholder='Say "Hey IGRIS" or type a command…'
                        onKeyDown={(_e) => {
                          if (_e.key === 'Enter' && !_e.shiftKey) {
                            _e.preventDefault();
                            handleSend();
                          }
                        }}
                      />
                      <button
                        id="sendBtn"
                        className="ob-send-btn"
                        onClick={handleSend}
                        title="Send"
                        aria-label="Send"
                      >
                        <svg
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.7"
                        >
                          <path d="M4 12l16-8-6 16-2.5-6.5L4 12z" />
                        </svg>
                      </button>
                    </div>
                    <button
                      ref={orbRef}
                      id="orb"
                      type="button"
                      className={`ob-orb ${['connecting', 'listening', 'thinking', 'speaking'].includes(status) ? 'mic-active' : 'mic-inactive'}`}
                      aria-pressed={['connecting', 'listening', 'thinking', 'speaking'].includes(
                        status,
                      )}
                      onClick={() => {
                        if (['connecting', 'listening', 'thinking', 'speaking'].includes(status))
                          onStopSession();
                        else onStartSession();
                      }}
                      title={
                        ['connecting', 'listening', 'thinking', 'speaking'].includes(status)
                          ? 'Stop voice conversation'
                          : 'Talk to IGRIS'
                      }
                      aria-label="Toggle voice conversation"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <rect x="9" y="3" width="6" height="11" rx="3" />
                        <path d="M5 11a7 7 0 0014 0M12 18v3" />
                      </svg>
                    </button>
                  </div>
                </div>
                {currentImage && (
                  <PinnedImageViewer key={currentImage.id} images={currentImage.images} />
                )}
              </div>

              {/* DASHBOARD: all controls stay off the conversation surface. */}
              <div
                className={`ob-view ${view === 'dashboard' ? 'active' : ''}`}
                id="view-dashboard"
              >
                <div className="ob-panel ob-dashboard">
                  <div className="ob-dashboard-heading">
                    <h3>DASHBOARD</h3>
                    <div className="ob-sysmon">
                      CPU{' '}
                      <span id="cpuV">
                        {hardware?.cpuUsage !== undefined
                          ? Math.round(hardware.cpuUsage) + '%'
                          : '—'}
                      </span>{' '}
                      · RAM{' '}
                      <span id="ramV">
                        {hardware?.memoryUsagePercent !== undefined
                          ? Math.round(hardware.memoryUsagePercent) + '%'
                          : '—'}
                      </span>
                    </div>
                  </div>
                  <div className="ob-quickbar ob-dashboard-actions">
                    {QUICK_ACTIONS.map((a) => (
                      <button
                        key={a.id}
                        className="ob-qa"
                        id={a.id}
                        onClick={() => handleQuickAction(a.id)}
                      >
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.7"
                          dangerouslySetInnerHTML={{ __html: a.icon }}
                        />
                        {a.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* OPS */}
              <div className={`ob-view ${view === 'ops' ? 'active' : ''}`} id="view-ops">
                <div className="ob-panel">
                  <h3>SYSTEM DIAGNOSTICS</h3>
                  <div className="ob-stat-grid" id="statGrid">
                    <Stat k="STATUS" v={statusText} />
                    <Stat k="MODEL" v={settings.modelId || DEFAULT_MODEL_ID} />
                    <Stat
                      k="API KEY"
                      v={
                        (settings.apiKeyConfigured ?? Boolean(settings.apiKey))
                          ? '● SET'
                          : '✕ MISSING'
                      }
                      cls={(settings.apiKeyConfigured ?? Boolean(settings.apiKey)) ? 'ok' : 'bad'}
                    />
                    <Stat
                      k="NETWORK"
                      v={navigator.onLine ? 'ONLINE' : 'OFFLINE'}
                      cls={navigator.onLine ? 'ok' : 'bad'}
                    />
                    <Stat k="BATTERY" v={batteryLevel} />
                    <Stat
                      k="JS MEMORY"
                      v={
                        (performance as any).memory
                          ? Math.round((performance as any).memory.usedJSHeapSize / 1048576) + ' MB'
                          : '—'
                      }
                    />
                    <Stat
                      k="UPTIME"
                      v={
                        Math.floor(
                          (Date.now() - (window as any).__gemSessionStart || Date.now()) /
                            1000 /
                            60,
                        ) + 'm'
                      }
                    />
                    <Stat k="MESSAGES" v={conversation.length} />
                    <Stat k="LAST LATENCY" v={notice?.includes('latency') ? notice : '—'} />
                    <Stat k="TTS VOICES" v={VOICES.length} />
                    <Stat
                      k="MIC"
                      v={
                        'SpeechRecognition' in window || 'webkitSpeechRecognition' in window
                          ? 'READY'
                          : 'N/A'
                      }
                      cls={
                        'SpeechRecognition' in window || 'webkitSpeechRecognition' in window
                          ? 'ok'
                          : 'bad'
                      }
                    />
                    <Stat k="PLATFORM" v={navigator.platform} />
                  </div>
                  <div id="opsToggles">
                    {(() => {
                      type Toggle = [string, string, boolean, (v: boolean) => void];
                      const toggles: Toggle[] = [
                        ['Speak replies (native audio)', 'tts', true, () => {}],
                        ['Continuous conversation (native)', 'continuous', true, () => {}],
                        [
                          'Wake word',
                          'wakeWord',
                          settings.wakeWordEnabled ?? false,
                          (v: boolean) => onWakeWordChange(v),
                        ],
                        [
                          'Ask first',
                          'askFirst',
                          store.getSettings().askFirst,
                          (v: boolean) => {
                            store.setSettings({ askFirst: v });
                            onAutoApproveChange(!v);
                          },
                        ],
                        [
                          'Vision on demand',
                          'vision',
                          store.getSettings().vision,
                          (v: boolean) => store.setSettings({ vision: v }),
                        ],
                      ];
                      return toggles.map(([label, key, value, setter]) => (
                        <div key={key} className="ob-toggle-row">
                          <span>{label}</span>
                          <button
                            className={`ob-sw ${value ? 'on' : ''}`}
                            onClick={() => {
                              setter(!value);
                              showToast(label + ': ' + (!value ? 'ON' : 'OFF'));
                            }}
                          />
                        </div>
                      ));
                    })()}
                  </div>
                  <div className="ob-row">
                    <button className="ob-btn" id="opsTestApi" onClick={testApiKey}>
                      Test API
                    </button>
                    <button
                      className="ob-btn"
                      id="opsTestVoice"
                      onClick={() => {
                        if (window.geminiHUD?.gemini) {
                          onStartSession();
                          setTimeout(
                            () =>
                              window.geminiHUD?.gemini.sendText(
                                'IGRIS voice engine online. All systems nominal.',
                              ),
                            2500,
                          );
                        }
                      }}
                    >
                      Test Voice
                    </button>
                    <button
                      className="ob-btn"
                      id="opsChime"
                      onClick={() => {
                        try {
                          const ctx = new (
                            window.AudioContext || (window as any).webkitAudioContext
                          )();
                          [880, 1320].forEach((f, i) => {
                            const o = ctx.createOscillator(),
                              g = ctx.createGain();
                            o.frequency.value = f;
                            o.type = 'sine';
                            o.connect(g);
                            g.connect(ctx.destination);
                            const t = ctx.currentTime + i * 0.09;
                            g.gain.setValueAtTime(0.0001, t);
                            g.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
                            g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
                            o.start(t);
                            o.stop(t + 0.3);
                          });
                        } catch {}
                      }}
                    >
                      Chime
                    </button>
                  </div>
                  <div className="ob-log-list" id="opsLogs">
                    {notice && (
                      <div>
                        <span className="t">{new Date().toLocaleTimeString()}</span>
                        {esc(notice)}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* SKILLS */}
              <div className={`ob-view ${view === 'skills' ? 'active' : ''}`} id="view-skills">
                <div className="ob-panel">
                  <h3>SKILLS MODULE</h3>
                  <div className="ob-skill-grid" id="skillGrid">
                    {SKILLS.map((s, i) => (
                      <button key={i} className="ob-skill" onClick={() => handleSkillClick(i)}>
                        <div className="n">
                          {s[0]} {s[1]}
                        </div>
                        <div className="d">{s[2]}</div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* TASKS */}
              <div className={`ob-view ${view === 'tasks' ? 'active' : ''}`} id="view-tasks">
                <div className="ob-panel">
                  <h3>TASK PROTOCOL</h3>
                  <div className="ob-task-input">
                    <input
                      id="taskInput"
                      placeholder="Add a directive…"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          addTask(e.currentTarget.value);
                          e.currentTarget.value = '';
                        }
                      }}
                    />
                    <button
                      className="ob-btn primary"
                      id="taskAdd"
                      onClick={() => {
                        const inp = document.getElementById('taskInput') as HTMLInputElement;
                        if (inp) {
                          addTask(inp.value);
                          inp.value = '';
                        }
                      }}
                    >
                      Add
                    </button>
                  </div>
                  <div id="taskList">
                    {tasks.length ? (
                      tasks.map((t, i) => (
                        <div key={i} className={`ob-task ${t.done ? 'done' : ''}`}>
                          <span className="cb" onClick={() => toggleTask(i)}>
                            <svg
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="3"
                            >
                              <path d="M4 12 l5 5L20 7" />
                            </svg>
                          </span>
                          <span className="txt">{esc(t.text)}</span>
                          <button className="del" onClick={() => deleteTask(i)}>
                            ×
                          </button>
                        </div>
                      ))
                    ) : (
                      <div
                        style={{
                          color: 'var(--ob-muted2)',
                          fontSize: '11px',
                          fontFamily: 'var(--ob-mono)',
                          letterSpacing: '3px',
                          textAlign: 'center',
                          padding: '24px',
                        }}
                      >
                        NO DIRECTIVES QUEUED
                      </div>
                    )}
                  </div>
                  <div className="ob-row">
                    <button className="ob-btn" id="taskPlan" onClick={planTasks}>
                      Ask IGRIS to plan my day
                    </button>
                  </div>
                </div>
              </div>

              {/* HISTORY */}
              <div className={`ob-view ${view === 'history' ? 'active' : ''}`} id="view-history">
                <div className="ob-panel">
                  <h3>PRIVATE SESSION</h3>
                  <div id="sessList" style={{ color: 'var(--ob-muted2)', padding: '24px' }}>
                    Conversation history is disabled. Closing or starting a new session discards the
                    current chat.
                  </div>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>

      {/* TRAY ORB */}
      <button
        className="ob-tray-orb"
        id="trayOrb"
        onClick={() => {
          if (window.geminiHUD?.windowControl)
            window.geminiHUD.windowControl.setDisplayMode('full');
        }}
        title="IGRIS — click to reopen"
        aria-label="IGRIS — click to reopen"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M5 11a7 7 0 0014 0M12 18v3" />
        </svg>
      </button>

      {/* SETTINGS MODAL */}
      <div
        className={`ob-settings-overlay ${settingsOpen ? 'open' : ''}`}
        id="settingsOverlay"
        onClick={(e) => {
          if (e.target === e.currentTarget) closeSettings(false);
        }}
      >
        <div className="ob-settings-modal" id="settingsModal">
          <h2>Settings</h2>
          <div className="sub">IGRIS CORE CONFIGURATION</div>

          <div className="ob-set-sec">
            <h4>CONNECTION</h4>
            <div className="ob-f-row">
              <label>
                Gemini API Key{' '}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  style={{ color: 'var(--ob-accent)', fontSize: '11px' }}
                >
                  → get one free
                </a>
              </label>
              <div className="ob-key-row">
                <input
                  type="password"
                  id="setApiKey"
                  value={draftApiKey}
                  onChange={(e) => setDraftApiKey(e.target.value)}
                  placeholder="AIza…"
                />
                <button
                  className="ob-btn"
                  id="setShowKey"
                  onClick={() => {
                    const k = document.getElementById('setApiKey') as HTMLInputElement;
                    k.type = k.type === 'password' ? 'text' : 'password';
                  }}
                >
                  {(document.getElementById('setApiKey') as HTMLInputElement)?.type === 'password'
                    ? 'Show'
                    : 'Hide'}
                </button>
                <button className="ob-btn" id="setTestKey" onClick={testApiKey}>
                  Test
                </button>
              </div>
            </div>
            <div className="ob-f-row">
              <label>Google read-only billing authorization</label>
              <div className="ob-key-row">
                <button
                  className="ob-btn"
                  id="setAuthorizeGoogle"
                  disabled={billingBusy}
                  onClick={() => void changeBillingAuthorization(false)}
                >
                  {billingBusy
                    ? 'Working…'
                    : billingStatus?.configured
                      ? 'Reauthorize Google'
                      : 'Authorize Google'}
                </button>
                {billingStatus?.configured && (
                  <button
                    className="ob-btn"
                    id="setForgetGoogle"
                    disabled={billingBusy}
                    onClick={() => void changeBillingAuthorization(true)}
                  >
                    Forget locally
                  </button>
                )}
              </div>
              <small>
                {billingStatus?.configured
                  ? 'Local renewable authorization saved; billing must still pass verification.'
                  : 'Select a Desktop OAuth client JSON and approve the two read-only scopes in your browser. No billing changes are made.'}
              </small>
              <small>
                Gemini Live: {status} ·{' '}
                {billingStatus?.strict
                  ? 'Strict free-only verification'
                  : 'Billing authorization not enabled'}
              </small>
              <small>
                Desktop planner: {billingStatus?.planner || 'Configuration unavailable'}. Local text
                commands remain independent of Gemini Live.
              </small>
            </div>
            <div className="ob-f-row">
              <label htmlFor="setModel">Model</label>
              <select
                id="setModel"
                value={HUD_MODELS.some((m) => m.id === draftCustomModel) ? draftCustomModel : ''}
                onChange={(e) => setDraftCustomModel(e.target.value)}
              >
                {HUD_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} · {MODEL_TAGS[m.id] || 'LIVE'}
                  </option>
                ))}
                <option value="">Custom model</option>
              </select>
            </div>
            {!HUD_MODELS.some((m) => m.id === draftCustomModel) && (
              <div className="ob-f-row">
                <label htmlFor="setCustomModel">Custom model ID</label>
                <input
                  type="text"
                  id="setCustomModel"
                  value={draftCustomModel}
                  onChange={(e) => setDraftCustomModel(e.target.value)}
                  placeholder="Enter model ID"
                />
              </div>
            )}
          </div>

          <div className="ob-set-sec">
            <h4>VOICE ENGINE</h4>
            <div className="ob-toggle-row">
              <span>
                Speak replies (native audio)
                <small>Controlled by Live model — not configurable</small>
              </span>
              <button className="ob-sw on" disabled />
            </div>
            <div className="ob-toggle-row">
              <span>
                Continuous conversation<small>Live session semantics — not configurable</small>
              </span>
              <button className="ob-sw on" disabled />
            </div>
            <div className="ob-toggle-row">
              <span>
                Auto-send voice commands<small>Live session semantics — not configurable</small>
              </span>
              <button className="ob-sw on" disabled />
            </div>
            <div className="ob-toggle-row">
              <span>
                Wake word listener<small>Say the wake phrase to activate hands-free</small>
              </span>
              <button
                className={`ob-sw ${settings.wakeWordEnabled ? 'on' : ''}`}
                onClick={() => onWakeWordChange(!settings.wakeWordEnabled)}
              />
            </div>
            <div className="ob-f-row" style={{ marginTop: '12px' }}>
              <label>Wake phrase</label>
              <input
                type="text"
                id="setWakePhrase"
                value={draftWakePhrase}
                onChange={(e) => setDraftWakePhrase(e.target.value)}
                placeholder="hey igris"
                disabled
              />
            </div>
            <div className="ob-f-row">
              <label htmlFor="setVoice">Voice</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <select
                  id="setVoice"
                  style={{ flex: 1, minWidth: 0 }}
                  value={draftVoice || DEFAULT_VOICE}
                  onChange={(e) => setDraftVoice(e.target.value)}
                >
                  {VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
                {settingsOpen && (
                  <VoicePreviewButton
                    key={(draftVoice || DEFAULT_VOICE) + status}
                    voice={draftVoice || DEFAULT_VOICE}
                    enabled={['idle', 'closed', 'error'].includes(status)}
                  />
                )}
              </div>
              <small id="voicePreviewNote" style={{ opacity: 0.7 }}>
                Free Google Chirp 3 HD reference · Live delivery may differ. Save &amp; Apply;
                reconnect voice to use the selection.
              </small>
            </div>
            <div className="ob-f-row">
              <label>
                Rate<small> (native voice)</small>
              </label>
              <div className="ob-range-row">
                <input
                  type="range"
                  id="setRate"
                  min="0.5"
                  max="1.8"
                  step="0.05"
                  value={draftRate}
                  onChange={(e) => setDraftRate(+e.target.value)}
                  disabled
                />
                <span className="val" id="valRate">
                  {draftRate}×
                </span>
              </div>
            </div>
            <div className="ob-f-row">
              <label>
                Pitch<small> (native voice)</small>
              </label>
              <div className="ob-range-row">
                <input
                  type="range"
                  id="setPitch"
                  min="0.5"
                  max="1.8"
                  step="0.05"
                  value={draftPitch}
                  onChange={(e) => setDraftPitch(+e.target.value)}
                  disabled
                />
                <span className="val" id="valPitch">
                  {draftPitch}
                </span>
              </div>
            </div>
          </div>

          <div className="ob-set-sec">
            <h4>BEHAVIOR</h4>
            <div className="ob-f-row">
              <label>
                System prompt<small> (not exposed by Live service)</small>
              </label>
              <textarea
                id="setSysPrompt"
                value={draftSysPrompt}
                onChange={(e) => setDraftSysPrompt(e.target.value)}
                disabled
              />
            </div>
            <div className="ob-f-row">
              <label>
                Temperature<small> (not exposed)</small>
              </label>
              <div className="ob-range-row">
                <input
                  type="range"
                  id="setTemp"
                  min="0"
                  max="1.5"
                  step="0.05"
                  value={draftTemp}
                  onChange={(e) => setDraftTemp(+e.target.value)}
                  disabled
                />
                <span className="val" id="valTemp">
                  {draftTemp}
                </span>
              </div>
            </div>
            <div className="ob-f-row">
              <label>
                Max output tokens<small> (not exposed)</small>
              </label>
              <div className="ob-range-row">
                <input
                  type="range"
                  id="setMaxTok"
                  min="256"
                  max="8192"
                  step="256"
                  value={draftMaxTok}
                  onChange={(e) => setDraftMaxTok(+e.target.value)}
                  disabled
                />
                <span className="val" id="valMaxTok">
                  {draftMaxTok}
                </span>
              </div>
            </div>
          </div>

          <div className="ob-set-sec">
            <h4>APPEARANCE</h4>
            <div className="ob-f-row">
              <label>Accent</label>
              <div className="ob-accent-dots" id="accentDots">
                {Object.entries(ACCENTS).map(([name, c]) => (
                  <span
                    key={name}
                    className={`ob-accent-dot ${draftSettings.accent === name ? 'sel' : ''}`}
                    data-a={name}
                    title={name}
                    style={{ background: c }}
                    onClick={() => {
                      setDraftSettings((s) => ({ ...s, accent: name }));
                      applyAccent(name);
                    }}
                  />
                ))}
              </div>
            </div>
            <div className="ob-f-row">
              <label htmlFor="setGlassIntensity">
                Glass intensity <small>(light → dense frost)</small>
              </label>
              <div className="ob-range-row">
                <input
                  type="range"
                  id="setGlassIntensity"
                  min="0"
                  max="100"
                  step="1"
                  value={draftGlassIntensity}
                  onChange={(e) => setDraftGlassIntensity(+e.target.value)}
                />
                <span className="val" id="valGlassIntensity">
                  {draftGlassIntensity}%
                </span>
              </div>
            </div>
            <div className="ob-f-row">
              <label htmlFor="setTranslucency">
                Background visibility <small>(0% solid · 100% maximum)</small>
              </label>
              <div className="ob-range-row">
                <input
                  type="range"
                  id="setTranslucency"
                  min="0"
                  max="100"
                  step="1"
                  value={draftTranslucency}
                  onChange={(e) => setDraftTranslucency(+e.target.value)}
                />
                <span className="val" id="valTranslucency">
                  {draftTranslucency}%
                </span>
              </div>
            </div>
            <div className="ob-f-row">
              <label>Window opacity</label>
              <div className="ob-range-row">
                <input
                  type="range"
                  id="setOpacity"
                  min="0.6"
                  max="1"
                  step="0.02"
                  value={draftOpacity}
                  onChange={(e) => setDraftOpacity(+e.target.value)}
                />
                <span className="val" id="valOpacity">
                  {Math.round(draftOpacity * 100)}%
                </span>
              </div>
            </div>
            <div className="ob-f-row">
              <label>Font size</label>
              <div className="ob-range-row">
                <input
                  type="range"
                  id="setFont"
                  min="12"
                  max="17"
                  step="0.5"
                  value={draftFontSize}
                  onChange={(e) => setDraftFontSize(+e.target.value)}
                />
                <span className="val" id="valFont">
                  {draftFontSize}px
                </span>
              </div>
            </div>
          </div>

          <div className="ob-set-sec">
            <h4>DATA</h4>
            <div className="ob-row" style={{ marginTop: 0 }}>
              <button
                className="ob-btn danger"
                id="dataWipe"
                onClick={() => {
                  if (
                    window.confirm(
                      'Wipe ALL IGRIS data (settings, sessions, tasks)? This cannot be undone.',
                    )
                  ) {
                    store.wipeAll();
                    window.location.reload();
                  }
                }}
              >
                Wipe all data
              </button>
            </div>
            <p
              style={{
                fontSize: '11px',
                color: 'var(--ob-muted2)',
                marginTop: '14px',
                lineHeight: 1.6,
              }}
            >
              Shortcuts: <b style={{ color: 'var(--ob-muted)' }}>Enter</b> send ·{' '}
              <b style={{ color: 'var(--ob-muted)' }}>Ctrl+K</b> focus input ·{' '}
              <b style={{ color: 'var(--ob-muted)' }}>Ctrl+L</b> clean display ·{' '}
              <b style={{ color: 'var(--ob-muted)' }}>Ctrl+,</b> settings ·{' '}
              <b style={{ color: 'var(--ob-muted)' }}>Esc</b> close / stop
            </p>
          </div>

          <div className="ob-row" style={{ justifyContent: 'flex-end' }}>
            <button className="ob-btn" id="setClose" onClick={() => closeSettings(false)}>
              Close
            </button>
            <button className="ob-btn primary" id="setSave" onClick={() => closeSettings(true)}>
              Save &amp; Apply
            </button>
          </div>
        </div>
      </div>

      <div id="ob-toasts" className="ob-toasts" role="status" ref={toastRef} />
      <input
        type="file"
        ref={fileInputRef}
        id="fileInput"
        accept="image/*"
        hidden
        onChange={handleFileInput}
      />
    </div>
  );
}

const orbRef = { current: null as HTMLButtonElement | null };

function Stat({ k, v, cls }: { k: string; v: string | number; cls?: string }) {
  return (
    <div className="ob-stat">
      <div className="ob-k">{k}</div>
      <div className={`ob-v ${cls || ''}`}>{v}</div>
    </div>
  );
}

function esc(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}

const SKILLS: Array<[string, string, string, string]> = [
  [
    '🎨',
    'SVG Studio',
    'Generate a polished vector graphic',
    'Create a beautiful SVG of a glowing phoenix rising, dark background, copper and amber gradients.',
  ],
  [
    '🌌',
    'Aurora Scene',
    'Landscape SVG demo',
    'Draw an SVG of a night mountain landscape with aurora borealis and a lake reflection.',
  ],
  ['📋', 'Explain Clipboard', 'Analyze copied text', '__CLIPBOARD__'],
  ['🖥', 'Summarize Screen', 'Vision screen digest', '__SCREEN__'],
  [
    '📊',
    'System Report',
    'Full diagnostics readout',
    'Give me a witty JARVIS-style system status report. Current time is ' +
      new Date().toLocaleString() +
      '.',
  ],
  [
    '✉️',
    'Draft Email',
    'Professional email writer',
    'Draft a short professional email asking my team for weekly status updates.',
  ],
  [
    '🃏',
    'Daily Brief',
    'News-style briefing template',
    'Give me a structured morning briefing template I can reuse: priorities, schedule, weather placeholder, focus tip.',
  ],
  [
    '🧠',
    'Explain Like Five',
    'Simplify any topic',
    'Explain how large language models work, like I am five, in 4 sentences.',
  ],
];

const SKILL_PROMPTS = SKILLS.map((s) => s[3]);

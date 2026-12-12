/**
 * Renderer-local namespaced storage for Obsidian HUD.
 * Keys are prefixed to avoid collisions with existing engine stores.
 */

import { DEFAULT_GEMINI_4_MODEL_ID } from '@gbl/shared';

const NS = 'ob:';

export interface ObSettings {
  modelId: string;
  accent: string;
  opacity: number;
  translucency: number;
  glassIntensity: number;
  fontSize: number;
  vision: boolean;
  askFirst: boolean;
  pinned: boolean;
  wakeWordEnabled: boolean;
}

export interface ObSession {
  id: number;
  title: string;
  date: string;
  messages: Array<{
    role: 'user' | 'ai' | 'sys';
    text: string;
    ts: number;
    model?: string;
    latency?: string;
  }>;
}

export interface ObTask {
  text: string;
  done: boolean;
  ts: number;
}

const DEFAULTS: ObSettings = {
  modelId: DEFAULT_GEMINI_4_MODEL_ID,
  accent: 'liquid',
  opacity: 1,
  translucency: 55,
  glassIntensity: 65,
  fontSize: 14,
  vision: true,
  askFirst: false,
  pinned: true,
  wakeWordEnabled: false,
};

function get<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(NS + key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function set(key: string, value: unknown): void {
  try {
    localStorage.setItem(NS + key, JSON.stringify(value));
  } catch {
    // ignore quota
  }
}

export const store = {
  // Settings
  getSettings(): ObSettings {
    const stored = get<Partial<ObSettings>>('settings', {});
    // Upgrade legacy default 'copper' once to the pure colorless Apple Liquid Glass theme.
    if (stored.accent === 'copper' && !get<boolean>('liquid_v1', false)) {
      const migrated = { ...DEFAULTS, ...stored, accent: 'liquid' } as ObSettings;
      set('settings', migrated);
      set('liquid_v1', true);
      return migrated;
    }
    return { ...DEFAULTS, ...stored } as ObSettings;
  },
  setSettings(partial: Partial<ObSettings>): ObSettings {
    const next = { ...store.getSettings(), ...partial };
    set('settings', next);
    return next;
  },

  // Conversation archives are disabled. Remove only the legacy history key.
  getSessions(): ObSession[] {
    store.clearSessions();
    return [];
  },
  addSession(session: Omit<ObSession, 'id'>): ObSession {
    store.clearSessions();
    return { ...session, id: Date.now() };
  },
  loadSession(_id: number): ObSession | undefined {
    store.clearSessions();
    return undefined;
  },
  clearSessions(): void {
    localStorage.removeItem(NS + 'sessions');
  },

  // Tasks
  getTasks(): ObTask[] {
    return get<ObTask[]>('tasks', []);
  },
  addTask(text: string): ObTask {
    const tasks = store.getTasks();
    const task: ObTask = { text, done: false, ts: Date.now() };
    set('tasks', [task, ...tasks]);
    return task;
  },
  toggleTask(index: number): void {
    const tasks = store.getTasks();
    if (tasks[index]) {
      tasks[index].done = !tasks[index].done;
      set('tasks', tasks);
    }
  },
  deleteTask(index: number): void {
    const tasks = store.getTasks();
    tasks.splice(index, 1);
    set('tasks', tasks);
  },
  clearTasks(): void {
    set('tasks', []);
  },

  // Data export (excludes engine secrets)
  exportAll(): string {
    const data = {
      settings: store.getSettings(),
      tasks: store.getTasks(),
      exportedAt: new Date().toISOString(),
    };
    return JSON.stringify(data, null, 2);
  },

  // Wipe
  wipeAll(): void {
    const keys = ['settings', 'tasks', 'sessions'];
    for (const k of keys) {
      localStorage.removeItem(NS + k);
    }
  },
};

// Accent application (CSS var override)
const ACCENTS: Record<string, string> = {
  liquid: '#ffffff',
  copper: '#e8975a',
  cyan: '#5ac8e8',
  violet: '#b58ae8',
  jade: '#6ed88a',
  crimson: '#e86a5a',
};

function hexA(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function lighten(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${Math.min(255, ((n >> 16) & 255) + 70)},${Math.min(255, ((n >> 8) & 255) + 60)},${Math.min(255, (n & 255) + 55)})`;
}

export function applyAccent(accent: string): void {
  const key = ACCENTS[accent] ? accent : 'liquid';
  const c = ACCENTS[key]!;
  const root = document.documentElement.style;
  if (key === 'liquid') {
    root.setProperty('--ob-accent', '#ffffff');
    root.setProperty('--ob-accent2', '#f1f5f9');
    root.setProperty('--ob-accent-dim', 'rgba(255,255,255,.14)');
    root.setProperty('--ob-line', 'rgba(255,255,255,.13)');
    root.setProperty('--ob-line2', 'rgba(255,255,255,.28)');
    return;
  }
  root.setProperty('--ob-accent', c);
  root.setProperty('--ob-accent2', lighten(c));
  root.setProperty('--ob-accent-dim', hexA(c, 0.14));
  root.setProperty('--ob-line', hexA(c, 0.16));
  root.setProperty('--ob-line2', hexA(c, 0.28));
}

export function applyTranslucency(translucency: number): void {
  if (typeof document === 'undefined') return;
  const clamped = Math.max(
    0,
    Math.min(100, Number.isFinite(translucency) ? translucency : DEFAULTS.translucency),
  );
  const t = clamped / 100; // 0 = solid opaque, 1 = highly translucent glass
  // The card tint fades quickly so the native acrylic stays visible across the
  // useful part of the slider, while 0 still approaches an opaque surface.
  const fade = Math.pow(1 - t, 2.3);
  const root = document.documentElement.style;
  root.setProperty('--ob-win-bg-a', (0.96 * fade).toFixed(3));
  root.setProperty('--ob-win-bg-b', (0.99 * fade).toFixed(3));
  root.setProperty('--ob-win-bg-c', (0.97 * fade).toFixed(3));
  // Inner panels keep their own density so navigation and the composer stay legible.
  root.setProperty('--ob-side-a', (0.94 - t * 0.88).toFixed(3));
  root.setProperty('--ob-side-b', (0.97 - t * 0.87).toFixed(3));
  root.setProperty('--ob-subbar-bg', (0.85 - t * 0.81).toFixed(3));
  root.setProperty('--ob-comp-a', (0.82 - t * 0.78).toFixed(3));
  root.setProperty('--ob-comp-b', (0.95 - t * 0.79).toFixed(3));
}

/** Cool tint density and surface sheen layered over the native acrylic backdrop. */
export function applyGlassIntensity(value: number): void {
  if (typeof document === 'undefined') return;
  const t =
    Math.max(0, Math.min(100, Number.isFinite(value) ? value : DEFAULTS.glassIntensity)) / 100;
  const root = document.documentElement.style;
  root.setProperty('--ob-frost-density', (0.02 + t * 0.2).toFixed(3));
  root.setProperty('--ob-frost-sheen', (0.02 + t * 0.1).toFixed(3));
}

// Initialize on import
const initialSettings = store.getSettings();
applyAccent(initialSettings.accent);
applyTranslucency(initialSettings.translucency);
applyGlassIntensity(initialSettings.glassIntensity);

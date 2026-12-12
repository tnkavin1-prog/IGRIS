// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ObsidianHUD } from '../../../apps/desktop-hud/src/renderer/ObsidianHUD.js';
import {
  store,
  applyTranslucency,
  applyGlassIntensity,
} from '../../../apps/desktop-hud/src/renderer/obsidian/store.js';
import type { HUDSettings } from '../../../apps/desktop-hud/src/main/types.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const baseHudSettings: HUDSettings = {
  apiKey: '',
  modelId: 'gemini-3.8-live',
  voice: 'Kore',
  autoApprove: false,
  alwaysOnTop: true,
  soundEffectsEnabled: true,
  soundVolume: 0.5,
};

function makeProps() {
  return {
    status: 'idle' as const,
    conversation: [],
    settings: { ...baseHudSettings },
    soundMuted: false,
    soundVolume: 0.5,
    isPinned: true,
    notice: null,
    onTogglePin: vi.fn(),
    onMinimize: vi.fn(),
    onClose: vi.fn(),
    onStartSession: vi.fn(),
    onStopSession: vi.fn(),
    onToggleSoundMute: vi.fn(),
    onSoundVolumeChange: vi.fn(),
    onAutoApproveChange: vi.fn(),
    onWakeWordChange: vi.fn(),
    onSaveApiKey: vi.fn(async () => ({ ok: true, message: 'Saved' })),
    onCollapseToBar: vi.fn(),
    onCollapseToOrb: vi.fn(),
    onOpenConsole: vi.fn(),
  };
}

function setRangeValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('ObsidianHUD translucency setting (0-100)', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('allows typing during listening and retains the draft when dispatch is rejected', async () => {
    const sendText = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    vi.stubGlobal('geminiHUD', {
      gemini: { sendText, updateSettings: vi.fn().mockResolvedValue(undefined) },
    });
    try {
      await act(async () =>
        root.render(
          <ObsidianHUD
            {...makeProps()}
            status="listening"
            settings={{ ...baseHudSettings, apiKeyConfigured: true }}
          />,
        ),
      );
      const prompt = host.querySelector('#prompt') as HTMLInputElement;
      prompt.value = 'Explain a triangle';
      await act(async () => {
        (host.querySelector('#sendBtn') as HTMLButtonElement).click();
      });
      expect(sendText).toHaveBeenCalledWith('Explain a triangle');
      expect(prompt.value).toBe('Explain a triangle');
      await act(async () => {
        (host.querySelector('#sendBtn') as HTMLButtonElement).click();
      });
      expect(prompt.value).toBe('');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('defaults translucency to 55 and maps 0..100 CSS tint variables with clamping', () => {
    expect(store.getSettings().translucency).toBe(55);

    applyTranslucency(0);
    expect(document.documentElement.style.getPropertyValue('--ob-win-bg-b')).toBe('0.990');

    applyTranslucency(100);
    expect(document.documentElement.style.getPropertyValue('--ob-win-bg-b')).toBe('0.000');

    applyTranslucency(-25);
    expect(document.documentElement.style.getPropertyValue('--ob-win-bg-b')).toBe('0.990');

    applyTranslucency(180);
    expect(document.documentElement.style.getPropertyValue('--ob-win-bg-b')).toBe('0.000');
  });

  it('previews glass intensity, rolls back on close, and persists on save', async () => {
    expect(store.getSettings().glassIntensity).toBe(65);
    applyGlassIntensity(0);
    const light = document.documentElement.style.getPropertyValue('--ob-frost-density');
    applyGlassIntensity(100);
    expect(
      Number(document.documentElement.style.getPropertyValue('--ob-frost-density')),
    ).toBeGreaterThan(Number(light));
    await act(async () => {
      root.render(<ObsidianHUD {...makeProps()} />);
    });
    await act(async () => {
      (host.querySelector('#wcSettings') as HTMLButtonElement).click();
    });
    await act(async () => {
      setRangeValue(host.querySelector('#setGlassIntensity') as HTMLInputElement, '90');
    });
    expect(host.querySelector('#valGlassIntensity')?.textContent).toBe('90%');
    const preview = document.documentElement.style.getPropertyValue('--ob-frost-density');
    await act(async () => {
      (host.querySelector('#setClose') as HTMLButtonElement).click();
    });
    expect(store.getSettings().glassIntensity).toBe(65);
    expect(document.documentElement.style.getPropertyValue('--ob-frost-density')).not.toBe(preview);
    await act(async () => {
      (host.querySelector('#wcSettings') as HTMLButtonElement).click();
    });
    await act(async () => {
      setRangeValue(host.querySelector('#setGlassIntensity') as HTMLInputElement, '90');
    });
    await act(async () => {
      (host.querySelector('#setSave') as HTMLButtonElement).click();
    });
    expect(store.getSettings().glassIntensity).toBe(90);
    expect(document.documentElement.style.getPropertyValue('--ob-frost-density')).toBe(preview);
  });

  it('exposes a 0-100 slider in Settings with live preview, cancel rollback, and save persistence', async () => {
    await act(async () => {
      root.render(<ObsidianHUD {...makeProps()} />);
    });

    const settingsBtn = host.querySelector('#wcSettings') as HTMLButtonElement;
    await act(async () => {
      settingsBtn.click();
    });

    const slider = host.querySelector('#setTranslucency') as HTMLInputElement;
    const readout = host.querySelector('#valTranslucency') as HTMLSpanElement;
    expect(slider).not.toBeNull();
    expect(slider.min).toBe('0');
    expect(slider.max).toBe('100');
    expect(slider.value).toBe('55');
    expect(readout.textContent).toBe('55%');

    // Drag to 100% -> live preview updates CSS custom property
    await act(async () => {
      setRangeValue(slider, '100');
    });
    expect(readout.textContent).toBe('100%');
    expect(document.documentElement.style.getPropertyValue('--ob-win-bg-b')).toBe('0.000');

    // Close without saving -> reverts CSS and leaves stored default at 55
    await act(async () => {
      (host.querySelector('#setClose') as HTMLButtonElement).click();
    });
    expect(store.getSettings().translucency).toBe(55);
    expect(document.documentElement.style.getPropertyValue('--ob-win-bg-b')).toBe('0.158');

    // Reopen, set to 85%, and Save -> persists to localStorage
    await act(async () => {
      settingsBtn.click();
    });
    await act(async () => {
      setRangeValue(host.querySelector('#setTranslucency') as HTMLInputElement, '85');
    });
    await act(async () => {
      (host.querySelector('#setSave') as HTMLButtonElement).click();
    });
    expect(store.getSettings().translucency).toBe(85);
    expect(document.documentElement.style.getPropertyValue('--ob-win-bg-b')).toBe('0.013');
  });

  it('starts an actual new session via its parent callback and discards the preceding conversation', async () => {
    const onNewSession = vi.fn(async () => true);
    const props = {
      ...makeProps(),
      onNewSession,
      conversation: [{ id: 'u1', kind: 'user' as const, text: 'Prior question', at: Date.now() }],
    };
    await act(async () => {
      root.render(<ObsidianHUD {...props} />);
    });
    const button = [...host.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'New Session',
    ) as HTMLButtonElement;
    expect(button).toBeTruthy();
    await act(async () => {
      button.click();
    });
    expect(onNewSession).toHaveBeenCalledTimes(1);
    expect(store.getSessions()).toEqual([]);
    expect(localStorage.getItem('ob:sessions')).toBeNull();
  });

  it('shows safe raster image attachments without source URLs inside the real Obsidian conversation', async () => {
    const safe =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4R0AAAAASUVORK5CYII=';
    const props = {
      ...makeProps(),
      conversation: [
        {
          id: 'a1',
          kind: 'assistant' as const,
          text: 'A real image',
          imageUrl: safe,
          sources: [{ title: 'Research publisher', url: 'https://example.org/article' }],
          at: Date.now(),
        },
        {
          id: 'a2',
          kind: 'assistant' as const,
          text: 'Untrusted URL',
          imageUrl: 'https://example.org/tracker.png',
          sources: [{ title: 'Unsafe link', url: 'javascript:alert(1)' }],
          at: Date.now(),
        },
      ],
    };
    await act(async () => {
      root.render(<ObsidianHUD {...props} />);
    });
    const images = [...host.querySelectorAll('.ob-viewer-image img')];
    expect(images).toHaveLength(1);
    expect(images[0]?.getAttribute('src')).toBe(safe);
    expect(host.textContent).not.toContain('Research publisher');
    expect(host.textContent).not.toContain('https://example.org/article');
    expect(host.textContent).not.toContain('Unsafe link');
  });

  it('pins web images and excludes the gallery from session archives', async () => {
    const safe =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4R0AAAAASUVORK5CYII=';
    const gallery = [
      {
        title: 'Excavation view',
        source: 'Museum',
        sourceUrl: 'https://example.org/excavation',
        dataUrl: safe,
      },
      {
        title: 'Site artefacts',
        source: 'Archive',
        sourceUrl: 'https://example.org/artefacts',
        dataUrl: safe,
      },
    ];
    const props = {
      ...makeProps(),
      onNewSession: vi.fn(async () => true),
      conversation: [
        {
          id: 'g1',
          kind: 'assistant' as const,
          text: 'Ephemeral image gallery',
          imageGallery: gallery,
          at: Date.now(),
        },
      ],
    };
    await act(async () => {
      root.render(<ObsidianHUD {...props} />);
    });
    expect(host.querySelectorAll('.ob-pinned-chat .ob-image-viewer')).toHaveLength(1);
    expect(host.querySelectorAll('.ob-viewer-thumbnails img')).toHaveLength(2);
    expect(host.querySelector('.ob-source-url')).toBeNull();
    expect(host.querySelector('.ob-gallery-source')).toBeNull();
    expect(host.querySelector('[aria-label="Next images"]')).toBeTruthy();
    const button = [...host.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'New Session',
    ) as HTMLButtonElement;
    await act(async () => {
      button.click();
    });
    expect(JSON.stringify(store.getSessions())).not.toContain('Ephemeral image gallery');
    expect(JSON.stringify(store.getSessions())).not.toContain(safe);
  });

  it('opens with maximum chat space and keeps quick actions in the grid dashboard', async () => {
    await act(async () => {
      root.render(<ObsidianHUD {...makeProps()} />);
    });
    const grid = host.querySelector('#wcSide') as HTMLButtonElement;
    expect(grid.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('.ob-win')?.classList.contains('no-side')).toBe(true);
    expect(host.querySelector('#view-chat')?.classList.contains('active')).toBe(true);
    expect(host.querySelector('#view-chat .ob-quickbar')).toBeNull();
    expect(host.querySelector('#visionPill')).toBeNull();
    expect(host.querySelector('#askFirstPill')).toBeNull();
    await act(async () => {
      grid.click();
    });
    expect(grid.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('#view-dashboard.active #qaAll')).toBeTruthy();
    expect(host.querySelector('#view-dashboard.active #qaOps')).toBeTruthy();
    expect(host.querySelector('#view-dashboard.active #qaNew')).toBeTruthy();
    await act(async () => {
      (host.querySelector('#qaOps') as HTMLButtonElement).click();
    });
    expect(host.querySelector('#view-ops.active #opsToggles')?.textContent).toContain('Ask first');
    await act(async () => {
      grid.click();
    });
    expect(grid.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('#view-chat.active')).toBeTruthy();
  });
  it('keeps only the compact composer and moves model selection into Settings', async () => {
    const props = makeProps();
    await act(async () => {
      root.render(<ObsidianHUD {...props} />);
    });
    expect(host.querySelector('#modelBtn')).toBeNull();
    expect(host.querySelector('.ob-voice-deck')).toBeNull();
    expect(host.querySelector('.ob-composer-footer')).toBeNull();
    expect(host.querySelector('#prompt')).toBeTruthy();
    expect(host.querySelector('#stopBtn')).toBeNull();
    const mic = host.querySelector('#orb') as HTMLButtonElement;
    expect(mic.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      mic.click();
    });
    expect(props.onStartSession).toHaveBeenCalledTimes(1);
    await act(async () => {
      root.render(<ObsidianHUD {...props} status="connecting" />);
    });
    expect(mic.getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      mic.click();
    });
    expect(props.onStopSession).toHaveBeenCalledTimes(1);
    await act(async () => {
      root.render(<ObsidianHUD {...props} status="listening" />);
    });
    expect(mic.getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      root.render(<ObsidianHUD {...props} status="idle" />);
    });
    expect(mic.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      (host.querySelector('#wcSettings') as HTMLButtonElement).click();
    });
    const picker = host.querySelector('#setModel') as HTMLSelectElement;
    expect(picker.value).toBe('gemini-3.8-live');
    expect([...picker.options].map((o) => o.value)).toContain('gemini-4-hydrogen');
    await act(async () => {
      picker.value = 'gemini-4-hydrogen';
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      (host.querySelector('#setSave') as HTMLButtonElement).click();
    });
    expect(store.getSettings().modelId).toBe('gemini-4-hydrogen');
  });

  it('exposes maximize and restore on the title bar', async () => {
    const props = { ...makeProps(), onToggleMaximize: vi.fn() };
    await act(async () => {
      root.render(<ObsidianHUD {...props} isMaximized={false} />);
    });
    const button = host.querySelector('#wcMax') as HTMLButtonElement;
    expect(button.getAttribute('aria-label')).toBe('Maximize window');
    await act(async () => {
      button.click();
    });
    expect(props.onToggleMaximize).toHaveBeenCalledTimes(1);
    await act(async () => {
      root.render(<ObsidianHUD {...props} isMaximized={true} />);
    });
    expect(button.getAttribute('aria-label')).toBe('Restore floating window');
    expect((host.querySelector('.ob-rz') as HTMLElement).hidden).toBe(true);
    await act(async () => {
      button.click();
    });
    expect(props.onToggleMaximize).toHaveBeenCalledTimes(2);
  });
  it('keeps the latest gallery on the right in maximized mode across text turns and pins above chat when restored', async () => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4R0AAAAASUVORK5CYII=';
    const gallery = (title: string) => [
      { title, source: 'Archive', sourceUrl: 'https://example.org/' + title, dataUrl: png },
      {
        title: title + ' second',
        source: 'Archive',
        sourceUrl: 'https://example.org/' + title + '2',
        dataUrl: png,
      },
    ];
    const first = {
      id: 'g1',
      kind: 'assistant' as const,
      text: 'First gallery',
      imageGallery: gallery('First'),
      at: 1,
    };
    const next = {
      id: 'g2',
      kind: 'assistant' as const,
      text: 'Second gallery',
      imageGallery: gallery('Second'),
      at: 3,
    };
    const follow = { id: 'u1', kind: 'user' as const, text: 'Explain the picture', at: 2 };
    const props = makeProps();
    await act(async () =>
      root.render(<ObsidianHUD {...props} isMaximized conversation={[first]} />),
    );
    expect(host.querySelector('#chat img')).toBeNull();
    expect(host.querySelector('.ob-image-viewer img')?.getAttribute('alt')).toBe('First');
    expect(host.querySelector('.ob-image-viewer .ob-source-url')).toBeNull();
    expect(host.querySelector('.ob-image-viewer .ob-gallery-source')).toBeNull();
    await act(async () => {
      (
        host.querySelector('.ob-image-viewer [aria-label="Next images"]') as HTMLButtonElement
      ).click();
    });
    expect(host.querySelector('.ob-image-viewer img')?.getAttribute('alt')).toBe('First second');
    await act(async () =>
      root.render(<ObsidianHUD {...props} isMaximized conversation={[first, follow]} />),
    );
    expect(host.querySelector('#chat')?.textContent).toContain('Explain the picture');
    expect(host.querySelector('.ob-image-viewer img')?.getAttribute('alt')).toBe('First second');
    await act(async () =>
      root.render(<ObsidianHUD {...props} isMaximized conversation={[first, follow, next]} />),
    );
    expect(host.querySelector('.ob-image-viewer img')?.getAttribute('alt')).toBe('Second');
    await act(async () =>
      root.render(
        <ObsidianHUD {...props} isMaximized={false} conversation={[first, follow, next]} />,
      ),
    );
    expect(host.querySelector('.ob-pinned-chat .ob-viewer-image img')?.getAttribute('alt')).toBe(
      'Second',
    );
    expect(host.querySelector('#chat img')).toBeNull();
    await act(async () => {
      (host.querySelector('[aria-label="Next images"]') as HTMLButtonElement).click();
    });
    await act(async () =>
      root.render(
        <ObsidianHUD
          {...props}
          isMaximized={false}
          conversation={[first, follow, next, { ...follow, id: 'more' }]}
        />,
      ),
    );
    expect(host.querySelector('.ob-viewer-image img')?.getAttribute('alt')).toBe('Second second');
    await act(async () => root.render(<ObsidianHUD {...props} isMaximized conversation={[]} />));
    expect(host.querySelector('.ob-image-viewer img')).toBeNull();
  });

  it('purges legacy session storage and closes without confirmation or saving', async () => {
    localStorage.setItem(
      'ob:sessions',
      JSON.stringify([{ id: 1, title: 'old private chat', date: 'old', messages: [] }]),
    );
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    const props = {
      ...makeProps(),
      onClose: vi.fn(),
      conversation: [{ id: 'x', kind: 'user' as const, text: 'private question', at: 1 }],
    };
    await act(async () => root.render(<ObsidianHUD {...props} />));
    expect(localStorage.getItem('ob:sessions')).toBeNull();
    expect(host.querySelector('#wcExport')).toBeNull();
    await act(async () => {
      (host.querySelector('#wcClose') as HTMLButtonElement).click();
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('ob:sessions')).toBeNull();
    store.addSession({ title: 'must not persist', date: 'now', messages: [] });
    vi.unstubAllGlobals();
    expect(localStorage.getItem('ob:sessions')).toBeNull();
  });
  it('offers all 30 named voices and an on-demand preview beside the selector', async () => {
    await act(async () => root.render(<ObsidianHUD {...makeProps()} />));
    await act(async () => {
      (host.querySelector('#wcSettings') as HTMLButtonElement).click();
    });
    const picker = host.querySelector('#setVoice') as HTMLSelectElement;
    expect([...picker.options].filter((o) => o.value)).toHaveLength(30);
    expect([...picker.options].map((o) => o.value)).toContain('Achird');
    expect(host.querySelector('#playVoicePreview')).toBeTruthy();
    expect(host.querySelector('#voicePreviewNote')?.textContent).toContain('Chirp 3 HD');
  });
  it('uses IGRIS branding and wake phrase on the native HUD', async () => {
    await act(async () => root.render(<ObsidianHUD {...makeProps()} />));
    expect(host.querySelector('.ob-logo')?.textContent).toBe('IGRIS');
    expect(host.querySelector('#prompt')?.getAttribute('placeholder')).toContain('Hey IGRIS');
    await act(async () => {
      (host.querySelector('#wcSettings') as HTMLButtonElement).click();
    });
    expect((host.querySelector('#setWakePhrase') as HTMLInputElement).value).toBe('hey igris');
  });
  it('pins a valid SVG over the previous raster and restores it inline', async () => {
    const props = makeProps();
    const diagram = {
      id: 'svg1',
      kind: 'assistant' as const,
      text: 'Cylinder',
      svgMarkup:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400"><ellipse cx="320" cy="100" rx="100" ry="32" fill="#83bfff"/><path d="M220 100V300Q320 360 420 300V100" fill="#285b86"/></svg>',
      at: 1,
    };
    await act(async () =>
      root.render(<ObsidianHUD {...props} isMaximized conversation={[diagram]} />),
    );
    expect(host.querySelector('.ob-viewer-image img')?.getAttribute('src')).toContain(
      'data:image/svg+xml',
    );
    expect(host.querySelector('#chat .ob-msg-artifact')).toBeNull();
    await act(async () =>
      root.render(<ObsidianHUD {...props} isMaximized={false} conversation={[diagram]} />),
    );
    expect(host.querySelector('#chat .ob-msg-artifact')).toBeTruthy();
    expect(host.querySelector('.ob-image-viewer')).toBeNull();
  });
});

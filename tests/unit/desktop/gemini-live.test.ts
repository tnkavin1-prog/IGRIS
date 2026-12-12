import { describe, it, expect, beforeEach, vi } from 'vitest';
import { GeminiLiveService } from '../../../apps/desktop-hud/src/main/gemini-live.js';
import { CDPClient } from '../../../apps/desktop-hud/src/main/cdp-client.js';
import { NativeInputService } from '../../../apps/desktop-hud/src/main/native-input.js';
import { ComputerVisionService } from '../../../apps/desktop-hud/src/main/computer-vision.js';
import { AppManagerService } from '../../../apps/desktop-hud/src/main/app-manager.js';
import { computerOperator } from '../../../apps/desktop-hud/src/main/computer-operator.js';
import { autonomousAgent } from '../../../apps/desktop-hud/src/main/autonomous-agent.js';
import { SecurityAuditor } from '../../../apps/desktop-hud/src/main/security-auditor.js';
import type { PdfReader } from '../../../apps/desktop-hud/src/main/pdf-reader.js';
import type { VideoReader } from '../../../apps/desktop-hud/src/main/video-reader.js';

describe('GeminiLiveService', () => {
  let cdpClient: CDPClient;
  let service: GeminiLiveService;

  beforeEach(() => {
    cdpClient = new CDPClient(9222, '127.0.0.1');
    service = new GeminiLiveService(cdpClient, {
      nativeInput: new NativeInputService({ mockMode: true }),
      computerVision: new ComputerVisionService({ mockMode: true }),
      appManager: new AppManagerService({ mockMode: true }),
    });
  });

  it('delegates one complex goal per admitted turn and permits explicit offline agent commands', async () => {
    const guarded = new GeminiLiveService(cdpClient, {
      nativeInput: new NativeInputService({ mockMode: true }),
      computerVision: new ComputerVisionService({ mockMode: true }),
      appManager: new AppManagerService({ mockMode: true }),
      semanticDesktop: {} as any,
    });
    const state = guarded as any;
    const run = vi
      .spyOn(state, 'runComputerUseSession')
      .mockResolvedValue({ success: true, verified: true, mode: 'semantic' });
    try {
      expect(guarded.sendText('agent: inspect and update the fixture')).toBe(true);
      await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(state.localLaunchInFlight).toBe(false));
      const send = vi.fn();
      state.socket = { readyState: 1, send, bufferedAmount: 0, close: () => {} };
      await state.handleServerMessage(JSON.stringify({ setupComplete: {} }));
      guarded.sendText('Change the fixture');
      await state.handleToolCalls([
        { id: 'first-goal', name: 'autonomous_goal', args: { goal: 'Change the fixture' } },
      ]);
      await state.handleToolCalls([
        {
          id: 'second-goal',
          name: 'autonomous_goal',
          args: { goal: 'Change the same fixture again' },
        },
      ]);
      expect(run).toHaveBeenCalledTimes(2);
      expect(run.mock.calls[1]![1]).toMatchObject({ mode: 'semantic', smoothPointer: true });
    } finally {
      guarded.disconnect();
      run.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('routes an admitted voice goal and offline goal through Gemini semantic execution with smooth pointer', async () => {
    const guarded = new GeminiLiveService(cdpClient, {
      nativeInput: new NativeInputService({ mockMode: true }),
      computerVision: new ComputerVisionService({ mockMode: true }),
      appManager: new AppManagerService({ mockMode: true }),
      semanticDesktop: {} as any,
    });
    const state = guarded as any;
    const run = vi
      .spyOn(state, 'runComputerUseSession')
      .mockResolvedValue({ success: true, mode: 'semantic' });
    try {
      expect(guarded.sendText('agent: inspect the fixture')).toBe(true);
      await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(state.localLaunchInFlight).toBe(false));
      expect(run.mock.calls[0]![1]).toMatchObject({ mode: 'semantic', smoothPointer: true });
      state.socket = { readyState: 1, send: vi.fn(), bufferedAmount: 0, close: () => {} };
      await state.handleServerMessage(JSON.stringify({ setupComplete: {} }));
      guarded.sendText('Reveal the fixture receipt');
      await state.handleToolCalls([
        { id: 'visible-first', name: 'visual_goal', args: { goal: 'Reveal the fixture receipt' } },
      ]);
      expect(run).toHaveBeenCalledTimes(2);
      expect(run.mock.calls[1]![1]).toEqual({ mode: 'semantic', smoothPointer: true });
    } finally {
      guarded.disconnect();
      run.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('rejects a replay of a physical click with a new call ID until the next request', async () => {
    const chromePagePointer = vi
      .fn()
      .mockResolvedValue({ success: true, verified: true, scope: 'pointer_delivery_only' });
    const hud = new GeminiLiveService(cdpClient, {
      nativeInput: new NativeInputService({ mockMode: true }),
      computerVision: new ComputerVisionService({ mockMode: true }),
      appManager: new AppManagerService({ mockMode: true }),
      semanticDesktop: { chromePagePointer } as any,
    });
    const state = hud as any;
    state.socket = { readyState: 1, send: vi.fn(), bufferedAmount: 0, close: () => {} };
    const call = (id: string) =>
      state.handleToolCalls([
        { id, name: 'chrome_page_pointer', args: { name: 'Reveal', action: 'click' } },
      ]);
    try {
      await state.handleServerMessage(JSON.stringify({ setupComplete: {} }));
      hud.sendText('Click Reveal');
      await call('first');
      await call('replay');
      expect(chromePagePointer).toHaveBeenCalledTimes(1);
      state.beginQuestion('voice');
      await call('next-request');
      expect(chromePagePointer).toHaveBeenCalledTimes(2);
    } finally {
      hud.disconnect();
    }
  });

  it('routes exact typed launches locally without sending a cloud turn', async () => {
    const guarded = new GeminiLiveService(cdpClient, {
      nativeInput: new NativeInputService({ mockMode: true }),
      computerVision: new ComputerVisionService({ mockMode: true }),
      appManager: new AppManagerService({ mockMode: true }),
      semanticDesktop: {} as any,
    });
    const send = vi.fn();
    (guarded as any).socket = { readyState: 1, send, bufferedAmount: 0, close: () => {} };
    const launch = vi.spyOn(AppManagerService.prototype, 'launchApplication').mockResolvedValue({
      ok: true,
      verified: true,
      appName: 'chrome',
      windowTitle: 'Google Chrome',
    });
    try {
      expect(guarded.sendText('Open Chrome')).toBe(true);
      await vi.waitFor(() =>
        expect(
          guarded
            .getConversationSnapshot()
            .some((m) => m.kind === 'assistant' && m.text?.includes('Google Chrome')),
        ).toBe(true),
      );
      expect(launch).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
      expect(guarded.getConversationSnapshot().filter((m) => m.kind === 'user')).toHaveLength(1);
    } finally {
      guarded.disconnect();
      launch.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('stops desktop fallback actions after a failed application launch until another explicit question', async () => {
    const state = service as any;
    const send = vi.fn();
    state.socket = { readyState: 1, send, bufferedAmount: 0, close: () => {} };
    const launch = vi.spyOn(AppManagerService.prototype, 'launchApplication').mockResolvedValue({
      ok: false,
      verified: false,
      appName: 'chrome',
      error: 'Chrome window unavailable',
    });
    const maximize = vi.spyOn(AppManagerService.prototype, 'maximizeWindow');
    const capture = vi.spyOn(ComputerVisionService.prototype, 'captureScreen');
    try {
      await state.handleServerMessage(JSON.stringify({ setupComplete: {} }));
      service.sendText('Open Chrome');
      await state.handleToolCalls([
        { id: 'launch-fail', name: 'launch_application', args: { app_name: 'chrome' } },
      ]);
      await state.handleToolCalls([
        { id: 'max-after-fail', name: 'maximize_window', args: { window_title: 'chrome' } },
        { id: 'shot-after-fail', name: 'computer_use_screenshot', args: {} },
      ]);
      expect(launch).toHaveBeenCalledTimes(1);
      expect(maximize).not.toHaveBeenCalled();
      expect(capture).not.toHaveBeenCalled();
      expect(
        service
          .getConversationSnapshot()
          .some((m) => m.kind === 'assistant' && m.text?.includes('Chrome window unavailable')),
      ).toBe(true);
      service.sendText('Try opening Chrome again');
      await state.handleToolCalls([
        { id: 'new-launch', name: 'launch_application', args: { app_name: 'Google Chrome' } },
      ]);
      expect(launch).toHaveBeenCalledTimes(2);
    } finally {
      service.disconnect();
      launch.mockRestore();
      maximize.mockRestore();
      capture.mockRestore();
    }
  });

  it('runs at most one web lookup at a time for a question and never repeats a successful lookup', async () => {
    const search = vi.spyOn(
      await import('../../../apps/desktop-hud/src/main/web-search.js'),
      'webSearch',
    );
    let finish!: (value: any) => void;
    search.mockResolvedValue({
      query: 'duplicate',
      news: false,
      hits: [],
      providers: [],
      fetchedAt: '',
    });
    search.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const send = vi.fn();
    const state = service as any;
    state.socket = { readyState: 1, send, bufferedAmount: 0 };
    const first = state.handleToolCalls([
      { id: 'search-a', name: 'web_search', args: { query: 'historical states of India' } },
    ]);
    await vi.waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    const duplicate = state.handleToolCalls([
      { id: 'search-b', name: 'web_search', args: { query: '  HISTORICAL states of India ' } },
    ]);
    try {
      await vi.waitFor(() => expect(send).toHaveBeenCalled(), { timeout: 500 });
      expect(search).toHaveBeenCalledTimes(1);
      finish({
        query: 'historical states of India',
        news: false,
        hits: [
          { title: 'Evidence', url: 'https://example.com/source', snippet: 'Historical evidence' },
        ],
        providers: [],
        fetchedAt: '',
      });
      await Promise.all([first, duplicate]);
      await state.handleToolCalls([
        { id: 'search-c', name: 'web_search', args: { query: 'Indian states in 1956' } },
      ]);
      expect(search).toHaveBeenCalledTimes(1);
      expect(
        service
          .getConversationSnapshot()
          .filter((m) => m.kind === 'tool' && m.status === 'ok' && m.name === 'web_search'),
      ).toHaveLength(1);
    } finally {
      finish?.({ query: 'cancelled', news: false, hits: [], providers: [], fetchedAt: '' });
      service.disconnect();
      search.mockRestore();
    }
  });

  it('ignores unsolicited captions, audio and tool requests when there is no locally admitted input', async () => {
    const guarded = new GeminiLiveService(cdpClient, {
      nativeInput: new NativeInputService({ mockMode: true }),
      computerVision: new ComputerVisionService({ mockMode: true }),
      appManager: new AppManagerService({ mockMode: true }),
      voiceClassifier: { isSpeech: () => false, reset: () => {}, dispose: () => {} },
    });
    const state = guarded as any;
    const send = vi.fn(),
      audio = vi.fn();
    guarded.on('audio-chunk', audio);
    state.socket = { readyState: 1, send, bufferedAmount: 0 };
    const search = vi
      .spyOn(await import('../../../apps/desktop-hud/src/main/web-search.js'), 'webSearch')
      .mockResolvedValue({
        query: 'unexpected',
        news: false,
        hits: [],
        providers: [],
        fetchedAt: '',
      });
    try {
      await state.handleServerMessage(JSON.stringify({ setupComplete: {} }));
      await state.handleServerMessage(
        JSON.stringify({
          serverContent: {
            inputTranscription: { text: 'Sí.' },
            outputTranscription: { text: 'Please speak English.' },
            modelTurn: {
              parts: [{ inlineData: { data: 'AAAA', mimeType: 'audio/pcm;rate=24000' } }],
            },
            turnComplete: true,
          },
        }),
      );
      await state.handleServerMessage(
        JSON.stringify({
          toolCall: {
            functionCalls: [
              { id: 'unrequested', name: 'web_search', args: { query: 'unexpected' } },
            ],
          },
        }),
      );
      expect(
        guarded
          .getConversationSnapshot()
          .filter((m) => m.kind === 'user' || m.kind === 'assistant'),
      ).toHaveLength(0);
      expect(audio).not.toHaveBeenCalled();
      expect(search).not.toHaveBeenCalled();
      expect(guarded.sendText('Explain the Constitution')).toBe(true);
      await state.handleServerMessage(
        JSON.stringify({
          serverContent: { outputTranscription: { text: 'An answer.' }, turnComplete: true },
        }),
      );
      expect(
        guarded
          .getConversationSnapshot()
          .filter((m) => m.kind === 'assistant')
          .map((m) => m.text),
      ).toEqual(['An answer.']);
      await state.handleServerMessage(
        JSON.stringify({
          serverContent: {
            inputTranscription: { text: 'Ja.' },
            outputTranscription: { text: 'Unwanted response.' },
            turnComplete: true,
          },
        }),
      );
      expect(
        guarded
          .getConversationSnapshot()
          .filter((m) => m.kind === 'user')
          .map((m) => m.text),
      ).toEqual(['Explain the Constitution']);
    } finally {
      guarded.disconnect();
      search.mockRestore();
    }
  });

  it('uses the original sent PCM for independent captioning and never publishes the wrong-language provider text', async () => {
    let complete!: (text: string) => void;
    const caption = vi.fn(
      (_pcm: Buffer, _signal: AbortSignal) =>
        new Promise<string>((resolve) => {
          complete = resolve;
        }),
    );
    const guarded = new GeminiLiveService(cdpClient, {
      nativeInput: new NativeInputService({ mockMode: true }),
      computerVision: new ComputerVisionService({ mockMode: true }),
      appManager: new AppManagerService({ mockMode: true }),
      voiceClassifier: { isSpeech: () => true, reset: () => {}, dispose: () => {} },
      voiceCaptionTranscriber: caption,
    });
    const state = guarded as any;
    const sent: any[] = [];
    state.socket = {
      readyState: 1,
      send: (raw: string) => sent.push(JSON.parse(raw)),
      close: () => {},
      bufferedAmount: 0,
    };
    try {
      await state.handleServerMessage(JSON.stringify({ setupComplete: {} }));
      const id = guarded.getAudioStreamId()!,
        base = Date.now();
      const pcm = Buffer.alloc(2000);
      for (let i = 0; i < 1000; i++) pcm.writeInt16LE(Math.round(3500 * Math.sin(i * 0.08)), i * 2);
      for (let n = 0; n < 12; n++)
        expect(
          guarded.sendSequencedAudioChunk(pcm.toString('base64'), {
            streamId: id,
            sequence: n,
            sampleOffset: n * 1000,
            sampleCount: 1000,
            capturedAtMs: base,
            speaking: true,
          }),
        ).toBe(true);
      await state.handleServerMessage(
        JSON.stringify({ serverContent: { inputTranscription: { text: '¿Me oyes?' } } }),
      );
      expect(
        guarded
          .getConversationSnapshot()
          .filter((m) => m.kind === 'user')
          .map((m) => m.captionState),
      ).toEqual(['pending']);
      expect(guarded.getConversationSnapshot().some((m) => m.text?.includes('¿Me oyes?'))).toBe(
        false,
      );
      await state.handleServerMessage(
        JSON.stringify({
          serverContent: { outputTranscription: { text: 'Yes, I can hear you.' } },
        }),
      );
      expect(caption).toHaveBeenCalledTimes(1);
      const expected = Buffer.concat(
        sent
          .filter((x) => x.realtimeInput?.audio)
          .map((x) => Buffer.from(x.realtimeInput.audio.data, 'base64')),
      );
      expect(Buffer.compare(caption.mock.calls[0]![0], expected)).toBe(0);
      await state.handleServerMessage(
        JSON.stringify({
          serverContent: { inputTranscription: { text: ' ¿Me escuchas?' }, turnComplete: true },
        }),
      );
      expect(caption).toHaveBeenCalledTimes(1);
      expect(guarded.getConversationSnapshot().find((m) => m.kind === 'assistant')?.text).toBe(
        'Yes, I can hear you.',
      );
      complete('Can you hear me?');
      await vi.waitFor(() =>
        expect(guarded.getConversationSnapshot().find((m) => m.kind === 'user')).toMatchObject({
          text: 'Can you hear me?',
          captionState: 'complete',
        }),
      );
      expect(guarded.getConversationSnapshot().filter((m) => m.kind === 'user')).toHaveLength(1);
    } finally {
      guarded.disconnect();
    }
  });

  it('cancels an in-flight caption on session reset and cannot publish a late result', async () => {
    let complete!: (text: string) => void;
    let aborted = false;
    const guarded = new GeminiLiveService(cdpClient, {
      nativeInput: new NativeInputService({ mockMode: true }),
      computerVision: new ComputerVisionService({ mockMode: true }),
      appManager: new AppManagerService({ mockMode: true }),
      voiceClassifier: { isSpeech: () => true, reset: () => {}, dispose: () => {} },
      voiceCaptionTranscriber: (_pcm, signal) =>
        new Promise<string>((resolve) => {
          complete = resolve;
          signal.addEventListener('abort', () => {
            aborted = true;
          });
        }),
    });
    const state = guarded as any;
    state.socket = { readyState: 1, send: () => {}, close: () => {}, bufferedAmount: 0 };
    try {
      await state.handleServerMessage(JSON.stringify({ setupComplete: {} }));
      const id = guarded.getAudioStreamId()!,
        base = Date.now(),
        pcm = Buffer.alloc(2000);
      for (let i = 0; i < 1000; i++) pcm.writeInt16LE(Math.round(3500 * Math.sin(i * 0.08)), i * 2);
      for (let n = 0; n < 12; n++)
        guarded.sendSequencedAudioChunk(pcm.toString('base64'), {
          streamId: id,
          sequence: n,
          sampleOffset: n * 1000,
          sampleCount: 1000,
          capturedAtMs: base,
          speaking: true,
        });
      await state.handleServerMessage(
        JSON.stringify({
          serverContent: { outputTranscription: { text: 'Yes.' }, turnComplete: true },
        }),
      );
      expect(typeof complete).toBe('function');
      await guarded.resetConversation();
      expect(aborted).toBe(true);
      complete('A stale caption');
      await new Promise((r) => setTimeout(r, 0));
      expect(guarded.getConversationSnapshot()).toEqual([]);
    } finally {
      guarded.disconnect();
    }
  });

  it('keeps the original question through unconfirmed interruption during search and stops a repeated search loop', async () => {
    const guarded = new GeminiLiveService(cdpClient, {
      nativeInput: new NativeInputService({ mockMode: true }),
      computerVision: new ComputerVisionService({ mockMode: true }),
      appManager: new AppManagerService({ mockMode: true }),
      voiceClassifier: { isSpeech: () => true, reset: () => {}, dispose: () => {} },
    });
    const state = guarded as any;
    const send = vi.fn(),
      close = vi.fn();
    state.socket = { readyState: 1, send, close, bufferedAmount: 0 };
    const search = vi
      .spyOn(await import('../../../apps/desktop-hud/src/main/web-search.js'), 'webSearch')
      .mockResolvedValue({
        query: 'historical states',
        news: false,
        hits: [
          { title: 'Evidence', url: 'https://example.com/source', snippet: 'Historical evidence' },
        ],
        providers: [],
        fetchedAt: '',
      });
    try {
      await state.handleServerMessage(JSON.stringify({ setupComplete: {} }));
      const id = guarded.getAudioStreamId()!,
        base = Date.now();
      const pcm = Buffer.alloc(2000);
      for (let i = 0; i < 1000; i++) pcm.writeInt16LE(Math.round(3500 * Math.sin(i * 0.08)), i * 2);
      for (let n = 0; n < 6; n++)
        expect(
          guarded.sendSequencedAudioChunk(pcm.toString('base64'), {
            streamId: id,
            sequence: n,
            sampleOffset: n * 1000,
            sampleCount: 1000,
            capturedAtMs: base,
            speaking: true,
          }),
        ).toBe(true);
      await state.handleServerMessage(
        JSON.stringify({
          serverContent: {
            inputTranscription: { text: 'How many states were in India before 1956?' },
          },
        }),
      );
      const lookup = (id: string) =>
        state.handleServerMessage(
          JSON.stringify({
            toolCall: {
              functionCalls: [{ id, name: 'web_search', args: { query: 'historical states' } }],
            },
          }),
        );
      await lookup('one');
      await state.handleServerMessage(
        JSON.stringify({
          serverContent: { interrupted: true, inputTranscription: { text: 'Aha.' } },
        }),
      );
      expect(
        guarded
          .getConversationSnapshot()
          .filter((m) => m.kind === 'user')
          .map((m) => m.text),
      ).toEqual(['How many states were in India before 1956?']);
      await lookup('two');
      await lookup('three');
      expect(search).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalledTimes(1);
      expect(
        guarded
          .getConversationSnapshot()
          .some((m) => m.kind === 'assistant' && m.text?.includes('stopped the loop')),
      ).toBe(true);
    } finally {
      guarded.disconnect();
      search.mockRestore();
    }
  });

  it('keeps a lookup alive through a premature turn boundary and accepts audio without a transcript', async () => {
    const state = service as any;
    state.socket = { readyState: 1, send: vi.fn(), close: vi.fn() };
    state.beginQuestion('voice');
    const receive = (serverContent: object) =>
      state.handleServerMessage(JSON.stringify({ serverContent }));
    const search = vi.spyOn(
      await import('../../../apps/desktop-hud/src/main/web-search.js'),
      'webSearch',
    );
    let done!: (value: any) => void;
    search.mockImplementation(
      () =>
        new Promise((resolve) => {
          done = resolve;
        }),
    );
    try {
      const request = state.handleToolCalls([
        { id: 'w', name: 'web_search', args: { query: 'history' } },
      ]);
      await vi.waitFor(() => expect(search).toHaveBeenCalled());
      await receive({ turnComplete: true });
      expect(state.searchInFlight).toBe(true);
      done({
        query: 'history',
        hits: [{ title: 'History', url: 'https://example.org', snippet: 'Evidence' }],
      });
      await request;
      expect(state.socket.send).toHaveBeenCalledOnce();
      await receive({ turnComplete: true, interactionStatus: 'IN_PROGRESS' });
      expect(state.activeQuestion).toBe('voice');
      await receive({ modelTurn: { parts: [{ inlineData: { data: 'AAAAAA==' } }] } });
      expect(state.searchAnswerTimer).toBeNull();
      await receive({ turnComplete: true, interactionStatus: 'IDLE' });
      expect(state.activeQuestion).toBeNull();
      expect(service.getConversationSnapshot().some((m) => m.text?.includes('no answer'))).toBe(
        false,
      );
    } finally {
      search.mockRestore();
      service.disconnect();
    }
  });

  it('requests a spoken synthesis only once on an empty completed lookup and never replays actions', async () => {
    const state = service as any;
    const send = vi.fn();
    state.socket = { readyState: 1, send, close: vi.fn() };
    state.isSetupComplete = true;
    state.beginQuestion('voice');
    state.webSearchAttempts = 1;
    const receive = (serverContent: object) =>
      state.handleServerMessage(JSON.stringify({ serverContent }));
    await receive({ turnComplete: true });
    expect(JSON.parse(send.mock.calls[0]![0]).realtimeInput.text).toContain('Do not call');
    await state.handleServerMessage(
      JSON.stringify({
        toolCall: { functionCalls: [{ id: 'x', name: 'web_search', args: { query: 'again' } }] },
      }),
    );
    expect(state.webSearchAttempts).toBe(1);
    await receive({ turnComplete: true });
    expect(send.mock.calls.filter((c) => JSON.parse(c[0]).realtimeInput)).toHaveLength(1);
    expect(state.activeQuestion).toBeNull();
    service.disconnect();
  });

  it('ends a search turn that produces only a pre-search announcement, rather than claiming an answer', async () => {
    const state = service as any;
    const send = vi.fn();
    state.socket = { readyState: 1, send, bufferedAmount: 0 };
    const search = vi
      .spyOn(await import('../../../apps/desktop-hud/src/main/web-search.js'), 'webSearch')
      .mockResolvedValue({
        query: 'history',
        news: false,
        hits: [
          { title: 'Evidence', url: 'https://example.com/source', snippet: 'Historical evidence' },
        ],
        providers: [],
        fetchedAt: '',
      });
    try {
      await state.handleServerMessage(
        JSON.stringify({ serverContent: { outputTranscription: { text: 'I will search.' } } }),
      );
      await state.handleToolCalls([{ id: 'once', name: 'web_search', args: { query: 'history' } }]);
      await state.handleServerMessage(JSON.stringify({ serverContent: { turnComplete: true } }));
      expect(
        service
          .getConversationSnapshot()
          .some((m) => m.kind === 'assistant' && m.text?.includes('returned no answer')),
      ).toBe(true);
    } finally {
      service.disconnect();
      search.mockRestore();
    }
  });

  it('drops a stale search result after an interrupted voice turn', async () => {
    let finish!: (result: any) => void;
    const search = vi
      .spyOn(await import('../../../apps/desktop-hud/src/main/web-search.js'), 'webSearch')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    const state = service as any;
    const send = vi.fn();
    state.socket = { readyState: 1, send };
    const pending = state.handleToolCalls([
      { id: 'old-search', name: 'web_search', args: { query: 'old topic' } },
    ]);
    await vi.waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    await state.handleServerMessage(JSON.stringify({ serverContent: { interrupted: true } }));
    finish({
      query: 'old topic',
      news: false,
      hits: [{ title: 'Old citation', url: 'https://example.com/old', snippet: 'old' }],
      providers: [],
      fetchedAt: '',
    });
    await pending;
    expect(state.currentGroundingSources).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it('admits only current stream audio at the privileged IPC boundary', async () => {
    const state = service as any;
    const send = vi.fn();
    state.socket = { readyState: 1, send, bufferedAmount: 0 };
    await state.handleServerMessage(JSON.stringify({ setupComplete: {} }));
    const id = service.getAudioStreamId();
    expect(id).toBeTruthy();
    const frame = {
      streamId: id!,
      sequence: 0,
      sampleOffset: 0,
      sampleCount: 2,
      capturedAtMs: Date.now(),
      speaking: false,
    };
    expect(service.sendSequencedAudioChunk('AQIDBA==', frame)).toBe(true);
    expect(service.sendSequencedAudioChunk('AQIDBA==', frame)).toBe(false);
    expect(
      service.sendSequencedAudioChunk('AQIDBA==', {
        ...frame,
        sequence: 1,
        sampleOffset: 2,
        streamId: 'old',
      }),
    ).toBe(false);
    // The pre-roll gate has not accumulated its 250 ms lookahead yet.
    expect(send).not.toHaveBeenCalled();
    service.disconnect();
    expect(service.getAudioStreamId()).toBeNull();
    expect(
      service.sendSequencedAudioChunk('AQIDBA==', { ...frame, sequence: 1, sampleOffset: 2 }),
    ).toBe(false);
  });

  it('sends silence for isolated noise and preserves confirmed voice PCM at the real audio IPC boundary', async () => {
    const state = service as any;
    const send = vi.fn();
    state.socket = { readyState: 1, send, bufferedAmount: 0 };
    await state.handleServerMessage(JSON.stringify({ setupComplete: {} }));
    const id = service.getAudioStreamId()!;
    const base = Date.now();
    let seq = 0;
    const pulse = Buffer.alloc(2000);
    pulse.writeInt16LE(30000, 1000);
    const quiet = Buffer.alloc(2000);
    const voice = Buffer.alloc(2000);
    for (let i = 0; i < 1000; i++) voice.writeInt16LE(Math.round(2200 * Math.sin(i * 0.08)), 2 * i);
    const feed = (pcm: Buffer) => {
      const n = seq++;
      expect(
        service.sendSequencedAudioChunk(pcm.toString('base64'), {
          streamId: id,
          sequence: n,
          sampleOffset: n * 1000,
          sampleCount: 1000,
          capturedAtMs: base,
          speaking: false,
        }),
      ).toBe(true);
    };
    for (let i = 0; i < 20; i++) feed(i === 5 ? pulse : quiet);
    const audio = () => send.mock.calls.map((c) => JSON.parse(c[0]).realtimeInput.audio.data);
    expect(audio()).toHaveLength(16);
    expect(audio().every((x) => x === quiet.toString('base64'))).toBe(true);
    for (let i = 0; i < 5; i++) feed(voice);
    for (let i = 0; i < 16; i++) feed(quiet);
    for (let i = 0; i < 5; i++) feed(voice);
    for (let i = 0; i < 5; i++) feed(quiet);
    expect(audio().filter((x) => x === voice.toString('base64'))).toHaveLength(10);
    service.disconnect();
  });
  it('rejects invalid PCM and uses high/low water hysteresis without replaying dropped audio', () => {
    const state = service as any;
    const send = vi.fn();
    state.socket = { readyState: 1, send, bufferedAmount: 2 * 1024 * 1024 };
    state.isSetupComplete = true;
    expect(service.sendAudioChunk('AQIDBA==')).toBe(false);
    state.socket.bufferedAmount = 800 * 1024;
    expect(service.sendAudioChunk('AQIDBA==')).toBe(false);
    state.socket.bufferedAmount = 100;
    expect(service.sendAudioChunk('invalid!')).toBe(false);
    expect(service.sendAudioChunk('AQIDBA==')).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0]?.[0]).realtimeInput.audio.data).toBe('AQIDBA==');
  });

  it('publishes a validated interactive 3D scene from a Live tool without invoking another model', async () => {
    const state = service as any;
    const send = vi.fn();
    state.socket = { readyState: 1, send };
    const scene = {
      title: 'Two solids',
      objects: [
        { kind: 'box', position: [-2, 0, 0], size: [2, 2, 2], color: '#6dcaf1' },
        { kind: 'sphere', position: [2, 0, 0], size: [2, 2, 2], color: '#f6cc80' },
      ],
    };
    await state.handleToolCalls([
      {
        id: 'scene3d-ok',
        name: 'teach_interactive_3d',
        args: { scene_json: JSON.stringify(scene) },
      },
    ]);
    expect(service.getConversationSnapshot().find((m) => m.scene3d)?.scene3d).toMatchObject(scene);
    expect(
      JSON.parse(send.mock.calls[0]?.[0]).toolResponse.functionResponses[0].response.result,
    ).toMatchObject({ success: true, status: 'prepared' });
  });

  it('rejects a 3D scene with external assets or excessive geometry and never displays it', async () => {
    const state = service as any;
    const send = vi.fn();
    state.socket = { readyState: 1, send };
    const scene = {
      title: 'Unsafe',
      objects: [
        {
          kind: 'box',
          position: [0, 0, 0],
          size: [1000000, 1, 1],
          color: '#ffffff',
          asset: 'https://example.com/model.glb',
        },
      ],
    };
    await state.handleToolCalls([
      {
        id: 'scene3d-bad',
        name: 'teach_interactive_3d',
        args: { scene_json: JSON.stringify(scene) },
      },
    ]);
    expect(service.getConversationSnapshot().some((m) => m.scene3d)).toBe(false);
    expect(
      JSON.parse(send.mock.calls[0]?.[0]).toolResponse.functionResponses[0].response.result,
    ).toMatchObject({ success: false, verified: false, status: 'invalid' });
  });

  it('creates an explicitly requested interactive cylinder locally without a cloud connection', () => {
    expect(service.sendText('Show me an interactive 3D cylinder')).toBe(true);
    expect(
      service.getConversationSnapshot().find((m) => m.scene3d)?.scene3d?.objects[0]?.kind,
    ).toBe('cylinder');
  });

  it('rejects malformed tool coordinates before invoking native input', async () => {
    const send = vi.fn();
    (service as any).socket = { readyState: 1, send };
    const click = vi.spyOn((service as any).nativeInput, 'mouseClick');
    await (service as any).handleToolCalls([
      { id: 'malformed', name: 'computer_use_click', args: { x: '100', y: 200 } },
    ]);
    expect(click).not.toHaveBeenCalled();
    const result = JSON.parse(send.mock.calls[0]?.[0]).toolResponse.functionResponses[0].response
      .result;
    expect(result).toMatchObject({ success: false, verified: false, status: 'invalid' });
  });

  it('executes a replayed provider call ID only once, even for intentional-repeat tools', async () => {
    const send = vi.fn();
    (service as any).socket = { readyState: 1, send };
    const click = vi.spyOn((service as any).nativeInput, 'mouseClick');
    const call = { id: 'replayed-click', name: 'computer_use_click', args: { x: 100, y: 200 } };
    await (service as any).handleToolCalls([call]);
    await (service as any).handleToolCalls([call]);
    expect(click).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('returns a busy result for every overflow call without starting an executor', async () => {
    const sent: any[] = [];
    (service as any).socket = { readyState: 1, send: (v: string) => sent.push(JSON.parse(v)) };
    const queue = (service as any).toolQueue;
    vi.spyOn(queue, 'enqueue').mockReturnValue({ accepted: false, done: Promise.resolve() });
    const execute = vi.spyOn(service as any, 'executeToolCalls');
    await (service as any).handleServerMessage(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            { id: 'busy-a', name: 'launch_application', args: { appName: 'Chrome' } },
            { id: 'busy-b', name: 'web_search', args: { query: 'test' } },
          ],
        },
      }),
    );
    expect(execute).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(
      sent[0].toolResponse.functionResponses.map((r: any) => [
        r.id,
        r.response.result.status,
        r.response.result.success,
      ]),
    ).toEqual([
      ['busy-a', 'busy', false],
      ['busy-b', 'busy', false],
    ]);
    expect((service as any).pendingToolIds.size).toBe(0);
  });

  it('serializes tool batches from separate Live messages', async () => {
    const sent: any[] = [];
    (service as any).socket = {
      readyState: 1,
      send: (value: string) => sent.push(JSON.parse(value)),
    };
    let release!: (result: any) => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const navigate = vi
      .spyOn((service as any).browserGateway, 'navigate')
      .mockImplementationOnce(() => {
        started();
        return new Promise((resolve) => {
          release = resolve;
        });
      })
      .mockResolvedValue({ success: true });
    const handler = (service as any).handleServerMessage.bind(service);
    const first = handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            { id: 'one', name: 'navigate_to_url', args: { url: 'https://example.com/one' } },
          ],
        },
      }),
    );
    await entered;
    const second = handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            { id: 'two', name: 'navigate_to_url', args: { url: 'https://example.com/two' } },
          ],
        },
      }),
    );
    expect(navigate).toHaveBeenCalledTimes(1);
    release({ success: true });
    await Promise.all([first, second]);
    expect(navigate.mock.calls).toEqual([['https://example.com/one'], ['https://example.com/two']]);
    expect(sent).toHaveLength(2);
  });

  it.each(['disconnect', 'emergencyStop'] as const)(
    '%s cancels queued tools and suppresses stale responses',
    async (stop) => {
      const oldSend = vi.fn();
      (service as any).socket = { readyState: 1, send: oldSend, close: vi.fn() };
      let release!: (result: any) => void;
      let started!: () => void;
      const entered = new Promise<void>((resolve) => {
        started = resolve;
      });
      const navigate = vi
        .spyOn((service as any).browserGateway, 'navigate')
        .mockImplementation(() => {
          started();
          return new Promise((resolve) => {
            release = resolve;
          });
        });
      const handler = (service as any).handleToolCalls.bind(service);
      const first = handler([
        { id: 'old', name: 'navigate_to_url', args: { url: 'https://example.com/one' } },
      ]);
      await entered;
      const queued = handler([
        { id: 'queued', name: 'navigate_to_url', args: { url: 'https://example.com/two' } },
      ]);
      await service[stop]();
      const newSend = vi.fn();
      (service as any).socket = { readyState: 1, send: newSend };
      release({ success: true });
      await Promise.all([first, queued]);
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(oldSend).not.toHaveBeenCalled();
      expect(newSend).not.toHaveBeenCalled();
      expect(service.currentStatus).toBe('idle');
    },
  );

  it('honors server cancellation without waiting behind the active tool', async () => {
    const send = vi.fn();
    (service as any).socket = { readyState: 1, send };
    let release!: (result: any) => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const navigate = vi
      .spyOn((service as any).browserGateway, 'navigate')
      .mockImplementation(() => {
        started();
        return new Promise((resolve) => {
          release = resolve;
        });
      });
    const running = (service as any).handleToolCalls([
      { id: 'active', name: 'navigate_to_url', args: { url: 'https://example.com/one' } },
      { id: 'pending', name: 'navigate_to_url', args: { url: 'https://example.com/two' } },
    ]);
    await entered;
    await (service as any).handleServerMessage(
      JSON.stringify({
        toolCallCancellation: { ids: ['active', 'pending'] },
      }),
    );
    release({ success: true });
    await running;
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect((service as any).cancelledToolIds.size).toBe(0);
  });

  it.each([{ success: false }, { ok: false }, { verified: false }])(
    'shows explicit failure results honestly: %j',
    async (result) => {
      const messages: any[] = [];
      service.on('conversation-message', (message) => messages.push(message));
      vi.spyOn((service as any).browserGateway, 'navigate').mockResolvedValue(result);
      await (service as any).handleToolCalls([
        { id: 'failed', name: 'navigate_to_url', args: { url: 'https://example.com' } },
      ]);
      expect(messages.at(-1)).toMatchObject({ title: 'Failed: navigate_to_url', status: 'error' });
      const audit = (service as any).auditor.getAuditTrail();
      expect(audit.at(-1).details.success).toBe(false);
    },
  );

  it('loads default settings with gemini-3.8-live, Kore voice, and sound enabled', () => {
    const settings = service.currentSettings;
    expect(settings.modelId).toBe('gemini-3.8-live');
    expect(settings.voice).toBe('Kore');
    expect(settings.autoApprove).toBe(false);
    expect(settings.alwaysOnTop).toBe(true);
    expect(settings.soundEffectsEnabled).toBe(true);
    expect(settings.soundVolume).toBe(0.5);
    expect(settings.minimizeToTray).toBe(false);
  });

  it('audits tool metadata without typed secrets or raw arguments', async () => {
    const auditor = new SecurityAuditor({ mockMode: true });
    const live = new GeminiLiveService(cdpClient, {
      auditor,
      nativeInput: new NativeInputService({ mockMode: true }),
      computerVision: new ComputerVisionService({ mockMode: true }),
      appManager: new AppManagerService({ mockMode: true }),
    });
    await (live as any).handleToolCalls([
      { id: 'fixture', name: 'computer_use_type', args: { text: 'private-fixture-token' } },
    ]);
    const records = auditor.getAuditTrail();
    expect(records.map((entry) => entry.action)).toEqual(['tool:started', 'tool:completed']);
    expect(JSON.stringify(records)).not.toContain('private-fixture-token');
    expect(auditor.verifyChainIntegrity()).toBe(true);
    live.dispose();
  });

  it('exposes only credential presence to the renderer and preserves a saved key on blank replacement', () => {
    const field = 'api' + 'Key';
    service.updateSettings({ [field]: 'test-private-credential' });
    const event = vi.fn();
    service.on('settings-updated', event);
    const pub = service.rendererSettings;
    expect(JSON.stringify(pub)).not.toContain('test-private-credential');
    expect(pub.apiKeyConfigured).toBe(true);
    service.updateRendererSettings({ [field]: '', voice: 'Puck' });
    expect(service.currentSettings.apiKey).toBe('test-private-credential');
    expect(service.rendererSettings.voice).toBe('Puck');
    expect(JSON.stringify(event.mock.calls)).not.toContain('test-private-credential');
  });

  it('updates settings and emits settings-updated', () => {
    let updated: any = null;
    service.on('settings-updated', (s) => {
      updated = s;
    });

    service.updateSettings({
      voice: 'Puck',
      autoApprove: false,
      soundEffectsEnabled: false,
      soundVolume: 0.25,
    });
    expect(service.currentSettings.voice).toBe('Puck');
    expect(service.currentSettings.autoApprove).toBe(false);
    expect(service.currentSettings.soundEffectsEnabled).toBe(false);
    expect(service.currentSettings.soundVolume).toBe(0.25);
    expect(updated.voice).toBe('Puck');
    expect(updated.soundVolume).toBe(0.25);
  });

  it('correctly processes serverContent with transcription, audio, and interruption', async () => {
    const messages: any[] = [];
    let receivedAudio = false;
    let receivedInterrupted = false;
    let turnCompleted = false;

    service.on('conversation-message', (m) => messages.push(m));
    service.on('audio-chunk', () => {
      receivedAudio = true;
    });
    service.on('interrupted', () => {
      receivedInterrupted = true;
    });
    service.on('turn-complete', () => {
      turnCompleted = true;
    });

    // Simulate incoming server messages via private handler
    const handler = (service as any).handleServerMessage.bind(service);

    await handler(
      JSON.stringify({
        serverContent: {
          inputTranscription: { text: 'How do you derive the area of a circle sector?' },
        },
      }),
    );

    expect(messages.length).toBe(1);
    expect(messages[0].kind).toBe('user');
    expect(messages[0].text).toContain('circle sector');

    await handler(
      JSON.stringify({
        serverContent: {
          outputTranscription: {
            text: 'To derive the area of a sector, notice it is a fraction of πr².',
          },
          modelTurn: {
            parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'dGVzdA==' } }],
          },
        },
      }),
    );

    expect(messages.length).toBe(2);
    expect(messages[1].kind).toBe('assistant');
    expect(receivedAudio).toBe(true);

    await handler(
      JSON.stringify({
        serverContent: {
          interrupted: true,
        },
      }),
    );
    expect(receivedInterrupted).toBe(true);

    await handler(
      JSON.stringify({
        serverContent: {
          turnComplete: true,
        },
      }),
    );
    expect(turnCompleted).toBe(true);
  });

  it('assigns consistent turn ID to streaming outputTranscription chunks to form a single paragraph', async () => {
    const live = new GeminiLiveService(cdpClient);
    const messages: any[] = [];
    live.on('conversation-message', (m) => messages.push(m));

    const handler = (live as any).handleServerMessage.bind(live);

    // Emit two chunks in the same assistant turn
    await handler(
      JSON.stringify({
        serverContent: {
          outputTranscription: { text: 'I can capture ' },
        },
      }),
    );
    await handler(
      JSON.stringify({
        serverContent: {
          outputTranscription: { text: 'and process screenshots.' },
        },
      }),
    );

    expect(messages.length).toBe(2);
    expect(messages[0].id).toBe(messages[1].id);
    expect(messages[0].kind).toBe('assistant');
    expect(messages[1].kind).toBe('assistant');

    // Turn completes
    await handler(
      JSON.stringify({
        serverContent: {
          turnComplete: true,
        },
      }),
    );

    // Next turn gets a new ID
    await handler(
      JSON.stringify({
        serverContent: {
          outputTranscription: { text: 'Next response paragraph.' },
        },
      }),
    );

    expect(messages.length).toBe(3);
    expect(messages[2].id).not.toBe(messages[0].id);
  });

  it('handles teach_visual_blackboard tool call and emits blackboard-lesson', async () => {
    vi.spyOn(service as any, 'createIllustration').mockResolvedValue(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400"><rect width="80" height="80"/></svg>',
    );
    let emittedLesson: any = null;
    service.on('blackboard-lesson', (l) => {
      emittedLesson = l;
    });

    const handler = (service as any).handleServerMessage.bind(service);

    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_123',
              name: 'teach_visual_blackboard',
              args: {
                title: 'Derivation of Quadratic Formula',
                topic: 'Algebra',
                diagram_type: 'formula',
                latex_formula: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
                svg_markup: '<svg><rect/></svg>',
                steps: ['Divide by a', 'Complete the square', 'Take square root'],
                teaching_narration: 'Completing the square mirrors geometric squaring.',
              },
            },
          ],
        },
      }),
    );

    expect(emittedLesson).not.toBeNull();
    expect(emittedLesson.title).toBe('Derivation of Quadratic Formula');
    expect(emittedLesson.steps.length).toBe(3);
    expect(emittedLesson.latexFormula).toContain('\\frac{-b');
  });

  it('renders the reported cylinder and triangle through the actual Live tool without REST requests', async () => {
    const send = vi.fn(),
      emitted = vi.fn(),
      net = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    (service as any).socket = { readyState: 1, send };
    service.on('blackboard-lesson', emitted);
    try {
      const handle = (service as any).handleServerMessage.bind(service);
      for (const [id, title, request] of [
        ['c', '3D Cylinder', 'Can you draw on a 3D surface? Cylinder diagram SVG.'],
        ['t', 'Triangle', 'No, create SVG about a triangle.'],
      ]) {
        await handle(JSON.stringify({ serverContent: { inputTranscription: { text: request } } }));
        await handle(
          JSON.stringify({
            toolCall: {
              functionCalls: [
                { id, name: 'teach_visual_blackboard', args: { title, design_request: request } },
              ],
            },
          }),
        );
        // Separate requests are separate protocol turns, not separate tool calls.
        await handle(JSON.stringify({ serverContent: { turnComplete: true } }));
      }
      expect(emitted).toHaveBeenCalledTimes(2);
      expect(emitted.mock.calls[0]?.[0].svgMarkup).toContain('V = πr²h');
      expect(emitted.mock.calls[1]?.[0].svgMarkup).toContain('½ × b × h');
      expect(net).not.toHaveBeenCalled();
    } finally {
      net.mockRestore();
    }
  });

  it('renders a typed SVG without an API key or socket', async () => {
    const received = vi.fn();
    const net = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    service.on('conversation-message', received);
    try {
      expect(service.sendText('Create a cylinder SVG')).toBe(true);
      await vi.waitFor(() =>
        expect(received.mock.calls.some((c) => c[0].svgMarkup?.includes('V = πr²h'))).toBe(true),
      );
      expect(net).not.toHaveBeenCalled();
    } finally {
      net.mockRestore();
    }
  });

  it('does not execute repeated SVG tool requests for the same user utterance', async () => {
    const emitted = vi.fn(),
      send = vi.fn();
    (service as any).socket = { readyState: 1, send };
    service.on('blackboard-lesson', emitted);
    const handle = (service as any).handleServerMessage.bind(service);
    await handle(
      JSON.stringify({ serverContent: { inputTranscription: { text: 'Draw a cylinder SVG' } } }),
    );
    for (const id of ['repeat1', 'repeat2'])
      await handle(
        JSON.stringify({
          toolCall: {
            functionCalls: [
              {
                id,
                name: 'teach_visual_blackboard',
                args: { title: 'Cylinder', design_request: 'Draw a cylinder SVG' },
              },
            ],
          },
        }),
      );
    expect(emitted).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(send.mock.calls[1]![0]).toolResponse.functionResponses[0].response.result
        .deduplicated,
    ).toBe(true);
  });

  it('does not announce success for malformed SVG returned by a tool', async () => {
    vi.spyOn(service as any, 'createIllustration').mockResolvedValue(
      '<svg><path d="broken"></svg>',
    );
    const send = vi.fn();
    (service as any).socket = { readyState: 1, send };
    const emitted = vi.fn();
    service.on('blackboard-lesson', emitted);
    await (service as any).handleServerMessage(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'bad-svg',
              name: 'teach_visual_blackboard',
              args: {
                title: 'Cylinder',
                latex_formula: 'V=pi r^2 h',
                svg_markup: '<svg><path d="broken"></svg>',
                steps: [],
              },
            },
          ],
        },
      }),
    );
    expect(emitted).not.toHaveBeenCalled();
    expect(
      JSON.parse(send.mock.calls[0]![0]).toolResponse.functionResponses[0].response.result.success,
    ).toBe(false);
  });

  it('handles interactionStatus for extended thinking models', async () => {
    const handler = (service as any).handleServerMessage.bind(service);

    await handler(
      JSON.stringify({
        interactionStatus: 'IN_PROGRESS',
      }),
    );
    expect(service.currentStatus).toBe('thinking');

    await handler(
      JSON.stringify({
        interactionStatus: 'IDLE',
      }),
    );
    expect(service.currentStatus).toBe('listening');
  });

  it('formats tool responses with id, name, and standard result', async () => {
    vi.spyOn(service as any, 'createIllustration').mockResolvedValue(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400"><rect width="80" height="80"/></svg>',
    );
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1, // OPEN
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_math_1',
              name: 'teach_visual_blackboard',
              args: {
                title: 'Pythagorean Theorem',
                latex_formula: 'a^2 + b^2 = c^2',
                svg_markup: '<svg></svg>',
                steps: ['Construct square on hypotenuse'],
              },
            },
          ],
        },
      }),
    );

    expect(sentPayload).not.toBeNull();
    const responses = sentPayload.toolResponse.functionResponses;
    expect(responses.length).toBe(1);
    expect(responses[0].id).toBe('call_math_1');
    expect(responses[0].name).toBe('teach_visual_blackboard');
    expect(responses[0].response.result.success).toBe(true);
  });

  it.each([
    ['{}', false, false],
    ['{"filePath":"report.docx"}', false, true],
    ['[]', false, false],
    ['{"filePath":"report.docx"}', true, false],
  ])(
    'validates skill parameters and approval: %s dangerous=%s',
    async (paramsJson, dangerous, expected) => {
      const initialize = vi.spyOn(computerOperator, 'initialize').mockResolvedValue();
      const getSkill = vi.spyOn(computerOperator.registry, 'getSkill').mockReturnValue({
        id: 'office',
        name: 'Office',
        targetApp: 'Word',
        description: '',
        isAvailable: async () => true,
        getActions: () => [
          {
            name: 'createWordDoc',
            description: '',
            dangerous,
            parameters: [{ name: 'filePath', type: 'string', description: '', required: true }],
          },
        ],
        execute: async () => ({ success: true }),
        verify: async () => true,
      });
      const execute = vi
        .spyOn(computerOperator, 'executeSkillAction')
        .mockResolvedValue({ success: true });
      const verify = vi
        .spyOn(computerOperator.registry, 'verifyActionResult')
        .mockResolvedValue(true);
      service.updateSettings({ autoApprove: false });
      let payload: any;
      (service as any).socket = {
        readyState: 1,
        send: (str: string) => {
          payload = JSON.parse(str);
        },
      };
      try {
        await (service as any).handleToolCalls([
          {
            id: 'skill_1',
            name: 'execute_application_skill',
            args: { skillId: 'office', action: 'createWordDoc', paramsJson },
          },
        ]);
        expect(payload.toolResponse.functionResponses[0].response.result.success).toBe(expected);
        expect(execute.mock.calls.length).toBe(expected ? 1 : 0);
        if (expected)
          expect(payload.toolResponse.functionResponses[0].response.result.verified).toBe(true);
      } finally {
        initialize.mockRestore();
        getSkill.mockRestore();
        execute.mockRestore();
        verify.mockRestore();
      }
    },
  );

  it('does not count local text send as a provider acknowledgement', () => {
    (service as any).socket = { readyState: 1, bufferedAmount: 0, send: vi.fn() };
    (service as any).isSetupComplete = true;
    expect(service.sendText('A test message')).toBe(true);
    const health = (service as any).providerHealth.getSnapshot('gemini-live');
    expect(health.deliveriesAcked).toBe(0);
    expect(health.deliveriesSent).toBe(1);
  });

  it('withholds realtime media until setup completes, then formats audio and video', async () => {
    const sent: any[] = [];
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => sent.push(JSON.parse(str)),
    };

    service.sendAudioChunk('AQIDBA==');
    service.sendImageFrame('/9j/4AAQSkZJRg==');
    expect(sent).toHaveLength(0);

    await (service as any).handleServerMessage(JSON.stringify({ setupComplete: {} }));
    service.sendAudioChunk('AQIDBA==');
    expect(sent[0].realtimeInput.audio).toEqual({
      mimeType: 'audio/pcm;rate=16000',
      data: 'AQIDBA==',
    });

    service.sendImageFrame('/9j/4AAQSkZJRg==');
    expect(sent[1].realtimeInput.video).toEqual({
      mimeType: 'image/jpeg',
      data: '/9j/4AAQSkZJRg==',
    });
  });

  it('handles computer_use_click tool call and emits crosshair-target event', async () => {
    let crosshairTarget: any = null;
    service.on('crosshair-target', (t) => {
      crosshairTarget = t;
    });

    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_click_1',
              name: 'computer_use_click',
              args: { x: 500, y: 300, button: 'left', double: false, description: 'Submit Button' },
            },
          ],
        },
      }),
    );

    expect(sentPayload).not.toBeNull();
    const res = sentPayload.toolResponse.functionResponses[0];
    expect(res.name).toBe('computer_use_click');
    expect(res.response.result.success).toBe(true);
    expect(res.response.result.x).toBe(500);
    expect(res.response.result.y).toBe(300);

    expect(crosshairTarget).not.toBeNull();
    expect(crosshairTarget.x).toBe(500);
    expect(crosshairTarget.y).toBe(300);
  });

  it('handles computer_use_type and computer_use_hotkey tool calls', async () => {
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_type_1',
              name: 'computer_use_type',
              args: { text: 'Jarvis autonomous typing', press_enter: true },
            },
            {
              id: 'call_hotkey_1',
              name: 'computer_use_hotkey',
              args: { keys: ['Control', 's'] },
            },
          ],
        },
      }),
    );

    expect(sentPayload).not.toBeNull();
    const responses = sentPayload.toolResponse.functionResponses;
    expect(responses.length).toBe(2);
    expect(responses[0].name).toBe('computer_use_type');
    expect(responses[0].response.result.success).toBe(true);
    expect(responses[1].name).toBe('computer_use_hotkey');
    expect(responses[1].response.result.success).toBe(true);
  });

  it('handles computer_use_screenshot tool call and feeds frame to vision', async () => {
    const sentFrames: any[] = [];
    (service as any).isSetupComplete = true;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        const parsed = JSON.parse(str);
        if (parsed.realtimeInput?.video) {
          sentFrames.push(parsed.realtimeInput.video);
        }
      },
    };

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_shot_1',
              name: 'computer_use_screenshot',
              args: { target: 'screen', feed_to_vision: true },
            },
          ],
        },
      }),
    );

    expect(sentFrames.length).toBeGreaterThan(0);
    expect(sentFrames[0].mimeType).toBe('image/jpeg');
  });

  it('handles launch_application, switch_active_window, and run_system_command', async () => {
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_launch_1',
              name: 'launch_application',
              args: { app_name: 'notepad' },
            },
            {
              id: 'call_switch_1',
              name: 'switch_active_window',
              args: { window_title: 'notepad' },
            },
            {
              id: 'call_cmd_1',
              name: 'run_system_command',
              args: { command: 'Get-Date' },
            },
          ],
        },
      }),
    );

    expect(sentPayload).not.toBeNull();
    const responses = sentPayload.toolResponse.functionResponses;
    expect(responses.length).toBe(3);
    expect(responses[0].response.result.ok).toBe(true);
    expect(responses[1].response.result.success).toBe(true);
    expect(responses[2].response.result.ok).toBe(true);
  });

  it('refuses a blocked command and gates a dangerous one on the approval setting', async () => {
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_blocked_cmd',
              name: 'run_system_command',
              args: { command: 'format C: /q' },
            },
            {
              id: 'call_dangerous_cmd',
              name: 'run_system_command',
              args: { command: 'Remove-Item C:\\temp\\a.txt' },
            },
          ],
        },
      }),
    );

    const responses = sentPayload.toolResponse.functionResponses;
    expect(responses[0].response.result.blocked).toBe(true);
    expect(responses[0].response.result.success).toBe(false);
    expect(responses[1].response.result.blocked).toBe(true);
    expect(responses[1].response.result.reason).toContain('approval-required');
    // The refusal must tell the model how the user can unblock it.
    expect(responses[1].response.result.hint).toContain('Smart approval');
    expect(responses[0].response.result.hint).toBeUndefined();
  });

  it('handles tool parameter aliases seamlessly (appName, query, hotkey, cmd)', async () => {
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'alias_launch',
              name: 'launch_application',
              args: { appName: 'calc' },
            },
            {
              id: 'alias_switch',
              name: 'switch_active_window',
              args: { query: 'Chrome' },
            },
            {
              id: 'alias_hotkey',
              name: 'computer_use_hotkey',
              args: { hotkey: 'Win+R' },
            },
            {
              id: 'alias_cmd',
              name: 'run_system_command',
              args: { cmd: 'Get-Date' },
            },
          ],
        },
      }),
    );

    expect(sentPayload).not.toBeNull();
    const responses = sentPayload.toolResponse.functionResponses;
    expect(responses.length).toBe(4);
    expect(responses[0].response.result.ok).toBe(true);
    expect(responses[1].response.result.success).toBe(true);
    expect(responses[2].response.result.success).toBe(true);
    expect(responses[3].response.result.ok).toBe(true);
  });

  it('handles dedicated window operations: maximize_window, minimize_window, restore_window, close_window and mouse_scroll', async () => {
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_max_1',
              name: 'maximize_window',
              args: { window_title: 'Chrome' },
            },
            {
              id: 'call_min_1',
              name: 'minimize_window',
              args: { window_title: 'active' },
            },
            {
              id: 'call_res_1',
              name: 'restore_window',
              args: { window_title: 'Chrome' },
            },
            {
              id: 'call_scroll_1',
              name: 'mouse_scroll',
              args: { direction: 'down', amount: 500 },
            },
          ],
        },
      }),
    );

    expect(sentPayload).not.toBeNull();
    const responses = sentPayload.toolResponse.functionResponses;
    expect(responses.length).toBe(4);
    expect(responses[0].name).toBe('maximize_window');
    expect(responses[0].response.result.success).toBe(true);
    expect(responses[0].response.result.maximized).toBe(true);
    expect(responses[1].name).toBe('minimize_window');
    expect(responses[1].response.result.success).toBe(true);
    expect(responses[2].name).toBe('restore_window');
    expect(responses[2].response.result.success).toBe(true);
    expect(responses[3].name).toBe('mouse_scroll');
    expect(responses[3].response.result.success).toBe(true);
  });

  it('handles manage_browser_tabs and plan_autonomous_task', async () => {
    const run = vi
      .spyOn(autonomousAgent, 'startSession')
      .mockResolvedValue({ id: 'fixture-session', status: 'completed' } as any);
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_tab_1',
              name: 'manage_browser_tabs',
              args: { action: 'list' },
            },
            {
              id: 'call_plan_1',
              name: 'plan_autonomous_task',
              args: { goal: 'Open Notepad and type test summary' },
            },
            {
              id: 'call_state_1',
              name: 'get_desktop_state',
              args: {},
            },
          ],
        },
      }),
    );

    expect(sentPayload).not.toBeNull();
    const responses = sentPayload.toolResponse.functionResponses;
    expect(responses.length).toBe(3);
    expect(responses[0].name).toBe('manage_browser_tabs');
    expect(responses[1].name).toBe('plan_autonomous_task');
    expect(responses[1].response.result.success).toBe(true);
    expect(responses[1].response.result.sessionId).toBe('fixture-session');
    expect(run).toHaveBeenCalledWith('Open Notepad and type test summary', {
      autoApprove: false,
      mode: 'visual',
      smoothPointer: true,
    });
    run.mockRestore();
    expect(responses[2].name).toBe('get_desktop_state');
    expect(responses[2].response.result.cursor).toBeDefined();
  });

  it('handles tile_windows tool call with side-by-side and maximize-target layouts', async () => {
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_tile_1',
              name: 'tile_windows',
              args: { layout: 'side-by-side', target_app: 'notepad' },
            },
            {
              id: 'call_tile_2',
              name: 'tile_windows',
              args: { layout: 'maximize-target', target_app: 'Google Chrome' },
            },
            {
              id: 'call_tile_3',
              name: 'tile_windows',
              args: { layout: 'grid-2x2' },
            },
          ],
        },
      }),
    );

    expect(sentPayload).not.toBeNull();
    const responses = sentPayload.toolResponse.functionResponses;
    expect(responses.length).toBe(3);

    expect(responses[0].name).toBe('tile_windows');
    expect(responses[0].response.result.success).toBe(true);
    expect(responses[0].response.result.layout).toBe('side-by-side');
    expect(responses[0].response.result.tiledWindows).toHaveLength(2);

    expect(responses[1].name).toBe('tile_windows');
    expect(responses[1].response.result.success).toBe(true);
    expect(responses[1].response.result.layout).toBe('maximize-target');

    expect(responses[2].name).toBe('tile_windows');
    expect(responses[2].response.result.success).toBe(true);
    expect(responses[2].response.result.layout).toBe('grid-2x2');
    expect(responses[2].response.result.tiledWindows.length).toBeGreaterThanOrEqual(2);
  });

  it('handles human-like computer control tools: mouse_move, mouse_drag, click_element_by_text, press_key', async () => {
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_move_1',
              name: 'computer_use_mouse_move',
              args: { x: 300, y: 400 },
            },
            {
              id: 'call_drag_1',
              name: 'computer_use_mouse_drag',
              args: { start_x: 100, start_y: 100, end_x: 500, end_y: 500 },
            },
            {
              id: 'call_click_text_1',
              name: 'click_element_by_text',
              args: { text: 'CLOUD RESUME DOWNLOAD' },
            },
            {
              id: 'call_press_key_1',
              name: 'press_key',
              args: { key: 'PageDown' },
            },
          ],
        },
      }),
    );

    expect(sentPayload).not.toBeNull();
    const responses = sentPayload.toolResponse.functionResponses;
    expect(responses.length).toBe(4);
    expect(responses[0].name).toBe('computer_use_mouse_move');
    expect(responses[0].response.result.success).toBe(true);
    expect(responses[1].name).toBe('computer_use_mouse_drag');
    expect(responses[1].response.result.success).toBe(true);
    expect(responses[2].name).toBe('click_element_by_text');
    expect(responses[2].response.result.clickedText).toBe('CLOUD RESUME DOWNLOAD');
    expect(responses[3].name).toBe('press_key');
    expect(responses[3].response.result.key).toBe('PageDown');
  });

  it('emits telemetry-updated including hardware metrics (CPU, RAM, procs, uptime)', async () => {
    service.hardware.setMockMetrics({
      cpuUsage: 35.8,
      memoryUsagePercent: 52.4,
      activeProcessCount: 168,
      uptimeSeconds: 7200,
    });

    let lastTelemetry: any = null;
    service.on('telemetry-updated', (t) => {
      lastTelemetry = t;
    });

    await service.hardware.sampleMetrics();
    expect(lastTelemetry).not.toBeNull();
    expect(lastTelemetry.cpuUsage).toBe(35.8);
    expect(lastTelemetry.memoryUsagePercent).toBe(52.4);
    expect(lastTelemetry.processCount).toBe(168);
    expect(lastTelemetry.uptimeSeconds).toBe(7200);
  });

  describe('Round 5 Expanded Tools: Clipboard, CDP Multi-Tab, Multi-Monitor', () => {
    it('handles read_clipboard and write_clipboard tool calls', async () => {
      let sentPayload: any = null;
      (service as any).socket = {
        readyState: 1,
        send: (str: string) => {
          sentPayload = JSON.parse(str);
        },
      };

      // 1. write_clipboard
      await (service as any).handleServerMessage(
        JSON.stringify({
          toolCall: {
            functionCalls: [
              {
                id: 'call_clip_write',
                name: 'write_clipboard',
                args: { text: 'Gemini Live OS Clipboard Content' },
              },
            ],
          },
        }),
      );

      expect(sentPayload).not.toBeNull();
      let res = sentPayload.toolResponse.functionResponses[0];
      expect(res.name).toBe('write_clipboard');
      expect(res.response.result.success).toBe(true);
      expect(res.response.result.length).toBe('Gemini Live OS Clipboard Content'.length);

      // 2. read_clipboard
      await (service as any).handleServerMessage(
        JSON.stringify({
          toolCall: {
            functionCalls: [
              {
                id: 'call_clip_read',
                name: 'read_clipboard',
                args: {},
              },
            ],
          },
        }),
      );

      res = sentPayload.toolResponse.functionResponses[0];
      expect(res.name).toBe('read_clipboard');
      expect(res.response.result.success).toBe(true);
      expect(res.response.result.text).toBe('Gemini Live OS Clipboard Content');
      expect(res.response.result.hasText).toBe(true);
    });

    it('handles search_tab_content and close_duplicate_tabs tool calls', async () => {
      let sentPayload: any = null;
      (service as any).socket = {
        readyState: 1,
        send: (str: string) => {
          sentPayload = JSON.parse(str);
        },
      };

      vi.spyOn(cdpClient, 'searchTabContent').mockResolvedValue({
        query: 'quantum',
        totalTabs: 3,
        matchedTabs: [
          {
            id: 'tab_q',
            title: 'Quantum Computing',
            url: 'https://example.com/quantum',
            matchCount: 2,
            snippet: '...research in quantum computing...',
          },
        ],
      });

      vi.spyOn(cdpClient, 'closeDuplicateTabs').mockResolvedValue({
        closedCount: 2,
        closedTabs: [],
        remainingCount: 2,
      });

      // Call search_tab_content
      await (service as any).handleServerMessage(
        JSON.stringify({
          toolCall: {
            functionCalls: [
              {
                id: 'call_tab_search',
                name: 'search_tab_content',
                args: { query: 'quantum' },
              },
            ],
          },
        }),
      );

      let res = sentPayload.toolResponse.functionResponses[0];
      expect(res.name).toBe('search_tab_content');
      expect(res.response.result.matchedTabs).toHaveLength(1);
      expect(res.response.result.matchedTabs[0]?.id).toBe('tab_q');

      // Call close_duplicate_tabs
      await (service as any).handleServerMessage(
        JSON.stringify({
          toolCall: {
            functionCalls: [
              {
                id: 'call_tab_dedup',
                name: 'close_duplicate_tabs',
                args: {},
              },
            ],
          },
        }),
      );

      res = sentPayload.toolResponse.functionResponses[0];
      expect(res.name).toBe('close_duplicate_tabs');
      expect(res.response.result.closedCount).toBe(2);
    });

    it('handles duplicate, reload, and close_duplicates actions in manage_browser_tabs', async () => {
      let sentPayload: any = null;
      (service as any).socket = {
        readyState: 1,
        send: (str: string) => {
          sentPayload = JSON.parse(str);
        },
      };

      const dupSpy = vi.spyOn(cdpClient, 'duplicateTab').mockResolvedValue({
        id: 'dup_tab_1',
        title: 'Duplicated Tab',
        url: 'https://example.com',
        type: 'page',
        webSocketDebuggerUrl: '',
      });
      const reloadSpy = vi.spyOn(cdpClient, 'reloadTab').mockResolvedValue(true);
      const closeDupSpy = vi.spyOn(cdpClient, 'closeDuplicateTabs').mockResolvedValue({
        closedCount: 1,
        closedTabs: [],
        remainingCount: 1,
      });

      // 1. duplicate
      await (service as any).handleServerMessage(
        JSON.stringify({
          toolCall: {
            functionCalls: [
              {
                id: 'call_mgt_1',
                name: 'manage_browser_tabs',
                args: { action: 'duplicate', tab_id: 'tab_orig' },
              },
            ],
          },
        }),
      );
      expect(dupSpy).toHaveBeenCalledWith('tab_orig');
      expect(sentPayload.toolResponse.functionResponses[0].response.result.success).toBe(true);

      // 2. reload
      await (service as any).handleServerMessage(
        JSON.stringify({
          toolCall: {
            functionCalls: [
              {
                id: 'call_mgt_2',
                name: 'manage_browser_tabs',
                args: { action: 'reload', tab_id: 'tab_orig', ignore_cache: true },
              },
            ],
          },
        }),
      );
      expect(reloadSpy).toHaveBeenCalledWith('tab_orig', true);
      expect(sentPayload.toolResponse.functionResponses[0].response.result.success).toBe(true);

      // 3. close_duplicates
      await (service as any).handleServerMessage(
        JSON.stringify({
          toolCall: {
            functionCalls: [
              {
                id: 'call_mgt_3',
                name: 'manage_browser_tabs',
                args: { action: 'close_duplicates' },
              },
            ],
          },
        }),
      );
      expect(closeDupSpy).toHaveBeenCalled();
      expect(sentPayload.toolResponse.functionResponses[0].response.result.closedCount).toBe(1);
    });

    it('handles tile_windows with monitor_index on secondary display', async () => {
      let sentPayload: any = null;
      (service as any).socket = {
        readyState: 1,
        send: (str: string) => {
          sentPayload = JSON.parse(str);
        },
      };

      await (service as any).handleServerMessage(
        JSON.stringify({
          toolCall: {
            functionCalls: [
              {
                id: 'call_tile_mon2',
                name: 'tile_windows',
                args: {
                  layout: 'side-by-side',
                  target_app: 'Calculator',
                  monitor_index: 1,
                },
              },
            ],
          },
        }),
      );

      const res = sentPayload.toolResponse.functionResponses[0];
      expect(res.name).toBe('tile_windows');
      expect(res.response.result.success).toBe(true);
      expect(res.response.result.tiledWindows[0]?.bounds.x).toBe(1920);
      expect(res.response.result.tiledWindows[1]?.bounds.x).toBe(2880);
    });
  });

  it('executes smooth move, horizontal scroll, and key-state tools', async () => {
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };
    const input = (service as any).nativeInput as NativeInputService;
    const smooth = vi.spyOn(input, 'mouseMoveSmooth').mockResolvedValue(true);
    const hscroll = vi.spyOn(input, 'mouseHorizontalScrollAt').mockResolvedValue(true);
    const keyState = vi.spyOn(input, 'setKeyState').mockResolvedValue(true);

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_smooth',
              name: 'computer_use_mouse_move_smooth',
              args: { x: 100, y: 120, duration_ms: 400 },
            },
            {
              id: 'call_hscroll',
              name: 'computer_use_horizontal_scroll',
              args: { x: 50, y: 60, delta_x: 120 },
            },
            {
              id: 'call_key_state',
              name: 'computer_use_key_state',
              args: { key: 'Shift', down: true },
            },
          ],
        },
      }),
    );

    const responses = sentPayload.toolResponse.functionResponses;
    expect(responses.map((r: any) => r.name)).toEqual([
      'computer_use_mouse_move_smooth',
      'computer_use_horizontal_scroll',
      'computer_use_key_state',
    ]);
    expect(smooth).toHaveBeenCalledWith(100, 120, 400);
    expect(hscroll).toHaveBeenCalledWith(50, 60, 120);
    expect(keyState).toHaveBeenCalledWith('Shift', true);
    expect(responses.every((r: any) => r.response.result.success)).toBe(true);
  });

  it('reports an unacknowledged keystroke instead of claiming success', async () => {
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };
    const input = (service as any).nativeInput as NativeInputService;
    vi.spyOn(input, 'typeText').mockResolvedValue(false);
    vi.spyOn(input, 'sendHotkey').mockResolvedValue(false);

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_type_failed',
              name: 'computer_use_type',
              args: { text: 'hello', press_enter: true },
            },
            {
              id: 'call_hotkey_failed',
              name: 'computer_use_hotkey',
              args: { keys: 'Ctrl+S' },
            },
          ],
        },
      }),
    );

    const responses = sentPayload.toolResponse.functionResponses;
    // The native layer refused the input: the tool must not report success.
    expect(responses[0].response.result.success).toBe(false);
    expect(responses[0].response.result.acknowledged).toBe(false);
    expect(responses[0].response.result.error).toContain('did not acknowledge');
    expect(responses[1].response.result.success).toBe(false);
    expect(responses[1].response.result.acknowledged).toBe(false);
  });

  it('finds and opens local documents through the known-folder resolver', async () => {
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };
    const manager = (service as any).appManager;
    const findSpy = vi.spyOn(manager, 'findDocuments').mockResolvedValue([
      {
        path: 'C:\\Users\\tester\\OneDrive\\Desktop\\Q3 report.pdf',
        name: 'Q3 report.pdf',
        extension: '.pdf',
        sizeBytes: 1024,
        modifiedAt: Date.now(),
        folder: 'C:\\Users\\tester\\OneDrive\\Desktop',
        score: 100,
      },
    ]);
    const openSpy = vi
      .spyOn(manager, 'openDocument')
      .mockResolvedValue({ ok: true, windowTitle: 'Q3 report.pdf - Adobe Acrobat' });

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_find_doc',
              name: 'find_document',
              args: { query: 'report' },
            },
            {
              id: 'call_open_doc',
              name: 'open_document',
              args: { query: 'report' },
            },
          ],
        },
      }),
    );

    const responses = sentPayload.toolResponse.functionResponses;
    expect(findSpy).toHaveBeenCalledWith('report', 'desktop');
    expect(responses[0].response.result.success).toBe(true);
    expect(responses[0].response.result.documents[0].name).toBe('Q3 report.pdf');
    expect(openSpy).toHaveBeenCalledWith('C:\\Users\\tester\\OneDrive\\Desktop\\Q3 report.pdf');
    expect(responses[1].response.result.success).toBe(true);
    expect(responses[1].response.result.windowTitle).toContain('Acrobat');
  });

  it('analyses a video and sends its key frames to the model', async () => {
    const sent: any[] = [];
    (service as any).isSetupComplete = true;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => sent.push(JSON.parse(str)),
    };
    const reader = (service as any).videoReader as VideoReader;
    vi.spyOn(reader, 'analyze').mockResolvedValue({
      ok: true,
      filePath: 'E:\\clips\\demo.mp4',
      metadata: {
        width: 840,
        height: 480,
        durationSeconds: 9.2,
        frameRate: 24,
        codec: 'h264',
        audioCodec: 'aac',
        hasAudio: true,
        sizeBytes: 128_000,
      },
      frames: [
        { index: 1, timeSeconds: 0, path: 'E:\\temp\\frame_1.jpg', data: 'AAAA' },
        { index: 2, timeSeconds: 3, path: 'E:\\temp\\frame_2.jpg', data: 'BBBB' },
      ],
      audioPath: 'E:\\temp\\demo.wav',
      note: 'Audio extracted to a WAV file. Transcription is left to the caller.',
    });

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_analyse_video',
              name: 'analyze_video',
              args: { path: 'E:\\clips\\demo.mp4', max_frames: 4 },
            },
          ],
        },
      }),
    );

    const toolResponse = sent.find((m) => m.toolResponse)?.toolResponse.functionResponses[0]
      .response.result;
    expect(toolResponse.success).toBe(true);
    expect(toolResponse.metadata.width).toBe(840);
    expect(toolResponse.framesExtracted).toBe(2);
    expect(toolResponse.audioPath).toBe('E:\\temp\\demo.wav');
    // Two frames were pushed to the model as image frames.
    expect(sent.filter((m) => m.realtimeInput?.video).length).toBe(2);
  });

  it('reads a document through the PDF reader', async () => {
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };
    const reader = (service as any).pdfReader as PdfReader;
    vi.spyOn(reader, 'read').mockResolvedValue({
      ok: true,
      filePath: 'E:\\docs\\report.pdf',
      pageCount: 12,
      pages: [{ page: 1, text: 'Quarterly summary' }],
      text: 'Quarterly summary',
      truncated: false,
      scanned: false,
    });

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_read_doc',
              name: 'read_document',
              args: { path: 'E:\\docs\\report.pdf', max_pages: 5 },
            },
          ],
        },
      }),
    );

    const result = sentPayload.toolResponse.functionResponses[0].response.result;
    expect(result.success).toBe(true);
    expect(result.pageCount).toBe(12);
    expect(result.text).toContain('Quarterly summary');
  });

  it('maps model frame coordinates to the physical desktop before clicking', async () => {
    let sentPayload: any = null;
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => {
        sentPayload = JSON.parse(str);
      },
    };
    const input = (service as any).nativeInput as NativeInputService;
    const click = vi.spyOn(input, 'mouseClick').mockResolvedValue(true);

    (service as any).frameMapper.recordFrame({
      imageWidth: 1024,
      imageHeight: 576,
      displayBounds: { x: 0, y: 0, width: 2400, height: 1350 },
    });

    const handler = (service as any).handleServerMessage.bind(service);
    await handler(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: 'call_click_mapped',
              name: 'computer_use_click',
              args: { x: 512, y: 288 },
            },
          ],
        },
      }),
    );

    expect(click).toHaveBeenCalledWith(1200, 675, { button: 'left', double: false });
    const result = sentPayload.toolResponse.functionResponses[0].response.result;
    expect(result.x).toBe(1200);
    expect(result.y).toBe(675);
    expect(result.mappedFromFrame).toEqual({ x: 512, y: 288 });
  });

  it('slows the screen stream while idle and speeds it up while active', () => {
    (service as any).status = 'idle';
    expect((service as any).screenStreamInterval()).toBe(10_000);
    (service as any).status = 'closed';
    expect((service as any).screenStreamInterval()).toBe(10_000);
    (service as any).status = 'error';
    expect((service as any).screenStreamInterval()).toBe(10_000);
    (service as any).status = 'listening';
    expect((service as any).screenStreamInterval()).toBe(2_500);
  });

  it('stores resumption handles and re-uses them in the next setup', async () => {
    const sent: any[] = [];
    (service as any).socket = {
      readyState: 1,
      send: (str: string) => sent.push(JSON.parse(str)),
    };

    await (service as any).handleServerMessage(
      JSON.stringify({ sessionResumptionUpdate: { newHandle: 'handle-abc', resumable: true } }),
    );
    expect((service as any).resumeHandle).toBe('handle-abc');

    (service as any).sendSetup();
    const setup = sent[0].setup;
    const instruction = setup.systemInstruction.parts
      .map((p: { text: string }) => p.text)
      .join(' ');
    expect(instruction).toContain('English and Tamil only');
    expect(instruction).toContain('You are IGRIS,');
    expect(instruction).toContain('Indian English');
    expect(instruction).toContain('ask the user to repeat');
    expect(instruction).toContain('Do not include source lists or URLs');
    expect(instruction).toContain('Tamil grammar within the same sentence');
    expect(instruction).toContain('until the user explicitly changes');
    expect(instruction).toContain('calculate pannunga');
    expect(setup.generationConfig.speechConfig.languageCode).toBeUndefined();
    expect(setup.inputAudioTranscription.languageCodes).toEqual(['ta-IN', 'en-IN']);
    expect(
      setup.tools[0].functionDeclarations.find(
        (tool: { name: string }) => tool.name === 'web_search',
      ).behavior,
    ).toBe('BLOCKING');
    expect(setup.sessionResumption).toEqual({ handle: 'handle-abc' });
    expect(setup.contextWindowCompression).toEqual({ slidingWindow: {} });
    expect(setup.realtimeInputConfig.automaticActivityDetection).toEqual({
      disabled: false,
      startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
      endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
      prefixPaddingMs: 200,
      silenceDurationMs: 1600,
    });
  });

  it('does not schedule reconnects after an explicit disconnect', () => {
    vi.useFakeTimers();
    try {
      (service as any).manualDisconnect = true;
      (service as any).scheduleReconnect();
      expect((service as any).reconnectTimer).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('backs off when the connection drops unexpectedly', () => {
    vi.useFakeTimers();
    try {
      (service as any).manualDisconnect = false;
      const connectSpy = vi.spyOn(service, 'connect').mockResolvedValue(false);

      (service as any).scheduleReconnect();
      expect((service as any).reconnectTimer).not.toBeNull();
      expect((service as any).reconnectAttempts).toBe(1);

      vi.advanceTimersByTime(1_000);
      expect(connectSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

import { describe, it, expect, vi } from 'vitest';
import { GeminiLiveService } from '../../../apps/desktop-hud/src/main/gemini-live.js';
import type { CDPClient } from '../../../apps/desktop-hud/src/main/cdp-client.js';

function fixture() {
  const cdp = { isConnected: () => false, getActiveTab: async () => null } as unknown as CDPClient;
  const diagnose = vi.fn(async () => ({
    ok: true,
    incidentId: 'inc-fixture',
    category: 'hud_visibility',
    summary: 'Diagnostic evidence collected; no repair deployed.',
    repairStatus: 'diagnosis_only',
  }));
  const service = new GeminiLiveService(cdp, { selfDiagnosis: diagnose } as any);
  const messages: Array<{ kind: string; text?: string }> = [];
  service.on('conversation-message', (message) => messages.push(message));
  return { service, diagnose, messages };
}

describe('Gematron self-diagnosis routing', () => {
  it('routes explicit typed self-repair requests locally rather than requiring an API connection', async () => {
    const { service, diagnose, messages } = fixture();
    try {
      expect(service.sendText('Gematron, diagnose and repair yourself')).toBe(true);
      await vi.waitFor(() =>
        expect(diagnose).toHaveBeenCalledExactlyOnceWith(
          'Gematron, diagnose and repair yourself',
          'text',
        ),
      );
      await vi.waitFor(() =>
        expect(messages.some((m) => m.text?.includes('inc-fixture'))).toBe(true),
      );
    } finally {
      service.dispose();
    }
  });

  it('advertises and dispatches the self-diagnosis tool to the live model', async () => {
    const { service, diagnose } = fixture();
    const send = vi.fn();
    const state = service as any;
    state.socket = { readyState: 1, send };
    try {
      state.sendSetup();
      const declarations = JSON.parse(send.mock.calls[0]![0]).setup.tools.flatMap(
        (tool: any) => tool.functionDeclarations ?? [],
      );
      expect(declarations.some((d: any) => d.name === 'diagnose_self')).toBe(true);
      await state.executeToolCalls(
        [
          {
            id: 'diagnostic-1',
            name: 'diagnose_self',
            args: { summary: 'Floating HUD is invisible' },
          },
        ],
        state.executionGeneration,
        state.socket,
      );
      expect(diagnose).toHaveBeenCalledExactlyOnceWith('Floating HUD is invisible', 'voice');
      expect(send.mock.calls.some(([p]) => p.includes('inc-fixture'))).toBe(true);
    } finally {
      state.socket = null;
      service.dispose();
    }
  });
  it('routes a typed HUD repair through the trusted recovery handler', async () => {
    const cdp = {
      isConnected: () => false,
      getActiveTab: async () => null,
    } as unknown as CDPClient;
    const diagnose = vi.fn(async () => ({
      ok: true,
      summary: 'Diagnosis done',
      repairStatus: 'diagnosis_only',
    }));
    const repair = vi.fn(async () => ({
      status: 'repaired',
      summary: 'Runtime visibility verified',
    }));
    const service = new GeminiLiveService(cdp, {
      selfDiagnosis: diagnose,
      selfRecovery: repair,
    } as any);
    const messages: Array<{ kind: string; text?: string }> = [];
    service.on('conversation-message', (message) => messages.push(message));
    try {
      expect(service.sendText('Gematron, repair your HUD')).toBe(true);
      await vi.waitFor(() => expect(repair).toHaveBeenCalledTimes(1));
      await vi.waitFor(() =>
        expect(messages.some((m) => m.text?.includes('Runtime visibility verified'))).toBe(true),
      );
    } finally {
      service.dispose();
    }
  });

  it('exposes the native-consent recovery tool to voice and dispatches its result', async () => {
    const cdp = {
      isConnected: () => false,
      getActiveTab: async () => null,
    } as unknown as CDPClient;
    const repair = vi.fn(async () => ({ status: 'declined', summary: 'User declined recovery' }));
    const service = new GeminiLiveService(cdp, { selfRecovery: repair } as any);
    const send = vi.fn();
    const state = service as any;
    state.socket = { readyState: 1, send };
    try {
      state.sendSetup();
      const declarations = JSON.parse(send.mock.calls[0]![0]).setup.tools.flatMap(
        (tool: any) => tool.functionDeclarations ?? [],
      );
      expect(declarations.some((d: any) => d.name === 'repair_self_runtime')).toBe(true);
      await state.executeToolCalls(
        [{ id: 'repair-1', name: 'repair_self_runtime', args: { summary: 'HUD invisible' } }],
        state.executionGeneration,
        state.socket,
      );
      expect(repair).toHaveBeenCalledTimes(1);
      expect(send.mock.calls.some(([payload]) => payload.includes('User declined recovery'))).toBe(
        true,
      );
    } finally {
      state.socket = null;
      service.dispose();
    }
  });
  it('routes the reported sharp HUD corner defect to source review rather than visibility recovery', async () => {
    const cdp = {
      isConnected: () => false,
      getActiveTab: async () => null,
    } as unknown as CDPClient;
    const review = vi.fn(async () => ({ status: 'staged', summary: 'Corner proposal staged' }));
    const recovery = vi.fn(async () => ({ status: 'healthy', summary: 'Visible' }));
    const service = new GeminiLiveService(cdp, {
      selfSourceReview: review,
      selfRecovery: recovery,
    } as any);
    const messages: Array<{ text?: string }> = [];
    service.on('conversation-message', (m) => messages.push(m));
    try {
      const symptom =
        'No, the corner of the HUD is curved but also has a rectangular sharp edge. I want you to remove them.';
      expect(service.sendText(symptom)).toBe(true);
      await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(1));
      expect(recovery).not.toHaveBeenCalled();
      await vi.waitFor(() =>
        expect(messages.some((m) => m.text?.includes('Corner proposal staged'))).toBe(true),
      );
    } finally {
      service.dispose();
    }
  });

  it('advertises source review and dispatches visual defect requests in Live voice', async () => {
    const cdp = {
      isConnected: () => false,
      getActiveTab: async () => null,
    } as unknown as CDPClient;
    const review = vi.fn(async () => ({
      status: 'declined',
      summary: 'Source disclosure declined',
    }));
    const service = new GeminiLiveService(cdp, { selfSourceReview: review } as any);
    const send = vi.fn();
    const state = service as any;
    state.socket = { readyState: 1, send };
    try {
      state.sendSetup();
      const declarations = JSON.parse(send.mock.calls[0]![0]).setup.tools.flatMap(
        (tool: any) => tool.functionDeclarations ?? [],
      );
      expect(declarations.some((d: any) => d.name === 'review_self_source')).toBe(true);
      await state.executeToolCalls(
        [
          {
            id: 'source-1',
            name: 'review_self_source',
            args: { summary: 'Remove sharp rectangular corners on your HUD' },
          },
        ],
        state.executionGeneration,
        state.socket,
      );
      expect(review).toHaveBeenCalledTimes(1);
      expect(
        send.mock.calls.some(([payload]) => payload.includes('Source disclosure declined')),
      ).toBe(true);
    } finally {
      state.socket = null;
      service.dispose();
    }
  });
  it('routes a broken New Session button report to source review even when Live chooses diagnose_self', async () => {
    const cdp = {
      isConnected: () => false,
      getActiveTab: async () => null,
    } as unknown as CDPClient;
    const review = vi.fn(async () => ({
      status: 'staged',
      summary: 'Control repair proposal staged',
    }));
    const service = new GeminiLiveService(cdp, { selfSourceReview: review } as any);
    const send = vi.fn();
    const state = service as any;
    state.socket = { readyState: 1, send };
    try {
      const symptom =
        'I am clicking the new session button. It is not working. Can you repair that by yourself?';
      expect(service.sendText(symptom)).toBe(true);
      await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(1));
      await state.executeToolCalls(
        [{ id: 'broken-control-1', name: 'diagnose_self', args: { summary: symptom } }],
        state.executionGeneration,
        state.socket,
      );
      expect(review).toHaveBeenCalledTimes(2);
      expect(
        send.mock.calls.some(([payload]) => payload.includes('Control repair proposal staged')),
      ).toBe(true);
    } finally {
      state.socket = null;
      service.dispose();
    }
  });
  it('resets the previous provider history and ignores a late response from the old session', async () => {
    const { service, messages } = fixture();
    const state = service as any;
    let complete!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      complete = resolve;
    });
    const fetchMock = vi.fn(() => pending);
    vi.stubGlobal('fetch', fetchMock);
    try {
      state.settings = {
        ...state.settings,
        ['api' + 'Key']: 'fixture',
        modelId: 'gemini-4-hydrogen',
      };
      await state.handleServerMessage(
        JSON.stringify({
          serverContent: { inputTranscription: { text: 'old session' }, turnComplete: true },
        }),
      );
      expect(service.sendText('old turn')).toBe(true);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(await state.resetConversation()).toBe(true);
      expect(service.getConversationSnapshot()).toEqual([]);
      complete(
        new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: 'stale response' }] } }] }),
          { status: 200 },
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(service.getConversationSnapshot()).toEqual([]);
      expect(messages.some((m) => m.text === 'stale response')).toBe(false);
    } finally {
      service.dispose();
      vi.unstubAllGlobals();
    }
  });
});

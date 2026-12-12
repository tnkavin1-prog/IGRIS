import WebSocket from 'ws';
import { mergeStreamedText } from './conversation-projection.js';

export const speechLanguages = ['ta-IN', 'en-IN'];
const unsupportedScript = /\p{Script=Devanagari}/u;
export function usableCaption(text: string): boolean {
  return Boolean(text.trim()) && !unsupportedScript.test(text);
}

/** A caption-only socket for one locally admitted utterance. It has no tools,
 * conversation history, images or authority to send commands to the agent. */
export class LiveCaptions {
  private socket: WebSocket | null = null;
  private ready = false;
  private backlog: string[] = [];
  private committed = '';
  private timer?: ReturnType<typeof setTimeout>;

  constructor(url: string, key: string, preview: (text: string, final: boolean) => void) {
    const socket = new WebSocket(url, {
      headers: { 'x-goog-api-key': key },
      maxPayload: 256 * 1024,
    });
    this.socket = socket;
    this.timer = setTimeout(() => this.close(), 6000);
    this.timer.unref?.();
    socket.on('open', () =>
      this.send({
        setup: {
          model: 'models/gemini-transcribe-live-1',
          generationConfig: { responseModalities: ['TEXT'] },
          // Tamil bias reduces Romanization. The agent retains both English and Tamil hints.
          inputAudioTranscription: { languageCodes: ['ta-IN'] },
        },
      }),
    );
    socket.on('message', (raw) => {
      if (!this.socket) return;
      try {
        const message = JSON.parse(raw.toString());
        if (message.error) return this.close();
        if (message.setupComplete && !this.ready) {
          this.ready = true;
          clearTimeout(this.timer);
          this.timer = setTimeout(() => this.close(), 90000);
          this.timer.unref?.();
          const pending = this.backlog;
          this.backlog = [];
          for (const frame of pending) this.audio(frame);
        }
        const sc = message.serverContent;
        const final = sc?.inputTranscription?.text;
        const draft = sc?.interimInputTranscription?.text;
        if (typeof final === 'string' && usableCaption(final)) {
          this.committed = mergeStreamedText(this.committed, final).slice(0, 12000);
          preview(this.committed, true);
        }
        if (typeof draft === 'string' && usableCaption(draft))
          preview(mergeStreamedText(this.committed, draft).slice(0, 12000), false);
      } catch {
        this.close();
      }
    });
    socket.on('error', () => this.close());
    socket.on('close', () => this.close());
  }

  audio(data: string): void {
    if (!this.socket) return;
    if (!this.ready) {
      if (this.backlog.length >= 96) return this.close();
      this.backlog.push(data);
      return;
    }
    this.send({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data } } });
  }

  private send(payload: object): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount > 256 * 1024) return this.close();
    try {
      this.socket.send(JSON.stringify(payload));
    } catch {
      this.close();
    }
  }

  close(): void {
    const socket = this.socket;
    this.socket = null;
    this.backlog = [];
    clearTimeout(this.timer);
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
  }
}

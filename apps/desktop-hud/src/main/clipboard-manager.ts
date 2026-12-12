import { clipboard, ClipboardItem } from 'electron';
import { EventEmitter } from 'node:events';

export interface ClipboardServiceOptions {
  mockMode?: boolean;
}

/** Electron 45 asynchronous OS clipboard; only explicit mock mode uses local memory. */
export class ClipboardService extends EventEmitter {
  private mockMode: boolean;
  private mockText = '';
  private mockHtml = '';

  constructor(options: ClipboardServiceOptions = {}) {
    super();
    this.mockMode =
      options.mockMode ??
      (typeof clipboard === 'undefined' || typeof clipboard.readText !== 'function');
  }

  public setMockMode(enabled: boolean): void {
    this.mockMode = enabled;
  }
  public get isMockMode(): boolean {
    return this.mockMode;
  }

  public async readText(): Promise<string> {
    if (this.mockMode) return this.mockText;
    return await clipboard.readText();
  }

  public async writeText(text: string): Promise<boolean> {
    const val = String(text ?? '');
    try {
      if (this.mockMode) this.mockText = val;
      else await clipboard.writeText(val);
    } catch {
      return false;
    }
    this.emit('text-changed', val);
    return true;
  }

  public async hasText(): Promise<boolean> {
    return Boolean((await this.readText()).trim());
  }

  public async readHtml(): Promise<string> {
    if (this.mockMode) return this.mockHtml;
    for (const item of await clipboard.read()) {
      if (item.types.includes('text/html')) return await (await item.getType('text/html')).text();
    }
    return '';
  }

  public async writeHtml(html: string): Promise<boolean> {
    const val = String(html ?? '');
    try {
      if (this.mockMode) this.mockHtml = val;
      else await clipboard.write([new ClipboardItem({ 'text/html': val })]);
    } catch {
      return false;
    }
    this.emit('html-changed', val);
    return true;
  }

  public async writeContent(text: string, html?: string): Promise<boolean> {
    const val = String(text ?? '');
    if (html === undefined) return this.writeText(val);
    const markup = String(html);
    try {
      if (this.mockMode) {
        this.mockText = val;
        this.mockHtml = markup;
      } else await clipboard.write([new ClipboardItem({ 'text/plain': val, 'text/html': markup })]);
    } catch {
      return false;
    }
    this.emit('text-changed', val);
    this.emit('html-changed', markup);
    return true;
  }

  public clear(): void {
    if (this.mockMode) {
      this.mockText = '';
      this.mockHtml = '';
    } else clipboard.clear();
    this.emit('cleared');
  }

  public getMockBuffer(): { text: string; html: string } {
    return { text: this.mockText, html: this.mockHtml };
  }
  public setMockBuffer(data: { text?: string; html?: string }): void {
    if (data.text !== undefined) this.mockText = data.text;
    if (data.html !== undefined) this.mockHtml = data.html;
  }
}

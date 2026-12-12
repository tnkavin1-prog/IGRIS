import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

type VadModule = {
  _fvad_new(): number;
  _fvad_free(handle: number): void;
  _fvad_reset(handle: number): void;
  _fvad_set_sample_rate(handle: number, rate: number): number;
  _fvad_set_mode(handle: number, mode: number): number;
  _malloc(bytes: number): number;
  _free(ptr: number): void;
  _fvad_process(handle: number, ptr: number, count: number): number;
  HEAP16: Int16Array;
};
export interface SpeechClassifier {
  isSpeech(samples: Float32Array): boolean;
  reset(): void;
  dispose(): void;
}

/** WebRTC GMM VAD, 20 ms at 16 kHz. All inference is in-process, offline. */
export class WebRtcVoiceClassifier implements SpeechClassifier {
  private handle: number;
  private pointer: number;
  private carry = new Int16Array(320);
  private count = 0;
  private disposed = false;
  private constructor(private readonly wasm: VadModule) {
    this.handle = wasm._fvad_new();
    this.pointer = wasm._malloc(640);
    if (!this.handle || !this.pointer) {
      this.dispose();
      throw new Error('Could not allocate local voice detector');
    }
    try {
      this.configure();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  static async load(modulePath: string): Promise<WebRtcVoiceClassifier> {
    const { default: initialize } = (await import(pathToFileURL(modulePath).href)) as {
      default: (options: { wasmBinary: Uint8Array }) => Promise<VadModule>;
    };
    const wasmBinary = readFileSync(join(dirname(modulePath), 'fvad.wasm'));
    return new WebRtcVoiceClassifier(await initialize({ wasmBinary }));
  }
  private configure(): void {
    if (
      this.wasm._fvad_set_sample_rate(this.handle, 16000) !== 0 ||
      this.wasm._fvad_set_mode(this.handle, 2) !== 0
    )
      throw new Error('Could not configure local voice detector');
  }
  isSpeech(samples: Float32Array): boolean {
    if (this.disposed) throw new Error('Local voice detector is closed');
    let voiced = 0,
      total = 0;
    for (const v of samples) {
      this.carry[this.count++] = Math.round(
        Math.max(-1, Math.min(32767 / 32768, Number.isFinite(v) ? v : 0)) * 32768,
      );
      if (this.count !== 320) continue;
      this.wasm.HEAP16.set(this.carry, this.pointer >> 1);
      const detected = this.wasm._fvad_process(this.handle, this.pointer, 320);
      this.count = 0;
      if (detected < 0) throw new Error('Local voice detector rejected PCM');
      total++;
      voiced += detected;
    }
    return total > 0 && voiced * 2 >= total;
  }
  reset(): void {
    if (this.disposed) return;
    this.count = 0;
    this.carry.fill(0);
    this.wasm._fvad_reset(this.handle);
    this.configure();
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.count = 0;
    this.carry.fill(0);
    if (this.pointer) this.wasm._free(this.pointer);
    if (this.handle) this.wasm._fvad_free(this.handle);
    this.pointer = 0;
    this.handle = 0;
  }
}

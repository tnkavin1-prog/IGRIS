import type { SpeechClassifier } from './webrtc-voice-classifier.js';

/** Local advisory VAD. The server remains the turn-boundary authority; never discard silence or quiet speech. */
export class AdaptiveVoiceDetector {
  private floor = 0.004;
  private active = false;
  private onset = 0;
  private quiet = 0;
  observe(samples: Float32Array): { speaking: boolean; rms: number; noiseFloor: number } {
    if (!samples.length) return { speaking: this.active, rms: 0, noiseFloor: this.floor };
    let sum = 0,
      squares = 0;
    for (const value of samples) {
      const s = Number.isFinite(value) ? value : 0;
      sum += s;
      squares += s * s;
    }
    const rms = Math.sqrt(Math.max(0, squares / samples.length - (sum / samples.length) ** 2));
    const ms = samples.length / 16;
    const voiced = rms > Math.max(0.012, this.floor * (this.active ? 2 : 3));
    if (voiced) {
      this.onset += ms;
      this.quiet = 0;
      if (this.onset >= 100) this.active = true;
    } else {
      this.onset = 0;
      this.quiet += ms;
      if (this.quiet >= 650) this.active = false;
      if (!this.active)
        this.floor = Math.max(0.001, Math.min(0.04, this.floor * 0.95 + rms * 0.05));
    }
    return { speaking: this.active, rms, noiseFloor: this.floor };
  }
}
/** A short lookahead preserves onset audio while replacing unconfirmed idle noise with zero PCM.
 * This is a conservative energy/transient gate, not a language or neural speech classifier.
 * Keep the provider's automatic endpointing; quiet within an utterance is never gated.
 */
export class SpeechInputGate {
  private pending: { samples: Float32Array; keep: boolean }[] = [];
  private queued = 0;
  private floor = 0.004;
  private onset = 0;
  private hold = 0;
  private activity = 0;
  get speechHeld(): boolean {
    return this.hold > 0 || this.onset > 0;
  }
  get activityId(): number {
    return this.activity;
  }
  constructor(private readonly classifier?: SpeechClassifier) {}
  reset(): void {
    this.pending = [];
    this.queued = 0;
    this.floor = 0.004;
    this.onset = 0;
    this.hold = 0;
    this.activity = 0;
    this.classifier?.reset();
  }
  dispose(): void {
    this.reset();
    this.classifier?.dispose();
  }
  process(samples: Float32Array): Float32Array[] {
    if (!samples.length) return [];
    let sum = 0,
      squares = 0,
      peak = 0;
    for (const v of samples) {
      const s = Number.isFinite(v) ? v : 0;
      sum += s;
      squares += s * s;
      peak = Math.max(peak, Math.abs(s));
    }
    const rms = Math.sqrt(Math.max(0, squares / samples.length - (sum / samples.length) ** 2));
    // A single click/impulse is not evidence of sustained speech.
    const speechLike = this.classifier?.isSpeech(samples) ?? true;
    const voiced =
      speechLike &&
      rms > Math.max(0.004, this.floor * (this.classifier ? 1.35 : 2.7)) &&
      peak / Math.max(rms, 1e-6) < 12;
    const active = this.hold > 0;
    if (voiced) this.onset += samples.length;
    else this.onset = 0;
    if (this.onset >= 1600) {
      if (!active) this.activity++;
      this.hold = 32000;
      // Include the preceding 250 ms of original audio (including unvoiced consonants).
      for (const frame of this.pending) frame.keep = true;
    } else if (this.hold > 0) this.hold = Math.max(0, this.hold - samples.length);
    if (!active && !voiced)
      this.floor = Math.max(0.001, Math.min(0.04, this.floor * 0.97 + rms * 0.03));
    this.pending.push({ samples, keep: this.hold > 0 || active });
    this.queued += samples.length;
    const output: Float32Array[] = [];
    while (this.pending.length && this.queued - this.pending[0]!.samples.length >= 4000) {
      const frame = this.pending.shift()!;
      this.queued -= frame.samples.length;
      output.push(frame.keep ? frame.samples : new Float32Array(frame.samples.length));
    }
    return output;
  }
}
export interface AudioFrameMetadata {
  streamId: string;
  sequence: number;
  sampleOffset: number;
  sampleCount: number;
  capturedAtMs: number;
  speaking: boolean;
}
export class AudioSequenceGate {
  private streamId: string | null = null;
  private sequence = -1;
  private endOffset = 0;
  private lastTime = -Infinity;
  begin(id: string): void {
    this.streamId = id;
    this.sequence = -1;
    this.endOffset = 0;
    this.lastTime = -Infinity;
  }
  end(): void {
    this.streamId = null;
  }
  admit(raw: unknown, count: number, now = Date.now()): boolean {
    if (!raw || typeof raw !== 'object') return false;
    const f = raw as AudioFrameMetadata;
    if (
      !this.streamId ||
      f.streamId !== this.streamId ||
      !Number.isSafeInteger(f.sequence) ||
      f.sequence <= this.sequence ||
      !Number.isSafeInteger(f.sampleOffset) ||
      f.sampleOffset < this.endOffset ||
      !Number.isSafeInteger(f.sampleCount) ||
      f.sampleCount !== count ||
      count <= 0 ||
      count > 4500 ||
      !Number.isFinite(f.capturedAtMs) ||
      f.capturedAtMs < this.lastTime ||
      now - f.capturedAtMs > 1500 ||
      f.capturedAtMs - now > 100 ||
      typeof f.speaking !== 'boolean'
    )
      return false;
    this.sequence = f.sequence;
    this.endOffset = f.sampleOffset + count;
    this.lastTime = f.capturedAtMs;
    return true;
  }
}

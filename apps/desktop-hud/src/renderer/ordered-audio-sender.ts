// Ordered, bounded capture delivery. Never silently discard the middle of an utterance.
export class OrderedAudioSender<T> {
  private queue: T[] = [];
  private active = false;
  private failed = false;
  private generation = 0;
  constructor(
    private readonly send: (frame: T) => Promise<boolean>,
    private readonly onError: (message: string) => void,
    private readonly limit = 16,
  ) {}
  push(frame: T): void {
    if (this.failed) return;
    if (this.queue.length + (this.active ? 1 : 0) >= this.limit) {
      this.fail('Microphone transport is overloaded. Reconnect to avoid missing words.');
      return;
    }
    this.queue.push(frame);
    if (!this.active) void this.drain(this.generation);
  }
  reset(): void {
    this.generation++;
    this.queue = [];
    this.active = false;
    this.failed = false;
  }
  private fail(message: string): void {
    this.failed = true;
    this.queue = [];
    this.onError(message);
  }
  private async drain(generation: number): Promise<void> {
    this.active = true;
    while (generation === this.generation && !this.failed && this.queue.length) {
      const frame = this.queue.shift()!;
      let ok = false;
      try {
        ok = await this.send(frame);
      } catch {}
      if (generation !== this.generation) return;
      if (!ok) {
        this.fail('Microphone audio was rejected. Reconnect to avoid a partial sentence.');
        break;
      }
    }
    if (generation === this.generation) this.active = false;
  }
}

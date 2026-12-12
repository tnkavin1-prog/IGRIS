/** Map successive speech fragments to scheduled Web Audio time. Gemini supplies
 * phrase boundaries, not word offsets. Only interpolate inside a phrase. */
export class SpokenCaption {
  private words: Array<{ end: number; at: number }> = [];
  private text = '';
  private phraseStart = 0;
  private phraseTime = 0;

  append(text: string, now: number, queuedThrough: number): void {
    if (!text || text === this.text) return;
    const words = Array.from(text.matchAll(/\S+/gu));
    if (!text.startsWith(this.text)) this.words = [];
    const count = this.words.length;
    this.text = text;
    if (count) this.words[count - 1]!.end = words[count - 1]!.index! + words[count - 1]![0].length;
    if (words.length === count) return;
    if (count && queuedThrough > this.phraseTime) {
      const size = count - this.phraseStart;
      for (let i = 0; i < size; i++) {
        const word = this.words[this.phraseStart + i]!;
        if (word.at > now)
          word.at = this.phraseTime + (i * (queuedThrough - this.phraseTime)) / size;
      }
    }
    this.phraseStart = count;
    this.phraseTime = count ? Math.max(now, queuedThrough) : now;
    const width = count ? 0.28 : Math.max(0.28, (queuedThrough - now) / words.length);
    for (let i = count; i < words.length; i++) {
      const word = words[i]!;
      this.words.push({
        end: word.index! + word[0].length,
        at: this.phraseTime + (i - count) * width,
      });
    }
  }

  visible(now: number): string {
    const next = this.words.findIndex((word) => word.at > now);
    if (next < 0) return this.text;
    return next ? this.text.slice(0, this.words[next - 1]!.end) : '';
  }
}

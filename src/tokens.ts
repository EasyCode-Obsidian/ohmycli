import { get_encoding as getEncoding } from 'tiktoken';
const encoders = new Map<string, ReturnType<typeof getEncoding>>();
const decoder = new TextDecoder();

export class TokenCounter {
  private encoder: ReturnType<typeof getEncoding>;
  private cache = new Map<string, number>();
  private cachedCharacters = 0;
  constructor(encoding: 'o200k_base' | 'cl100k_base' = 'o200k_base') {
    if (!encoders.has(encoding)) encoders.set(encoding, getEncoding(encoding));
    this.encoder = encoders.get(encoding)!;
  }
  count(value: unknown): number {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    const input = text ?? '';
    const cached = this.cache.get(input);
    if (cached !== undefined) return cached;
    const count = this.encoder.encode(input, [], []).length;
    if (input.length <= 200000) {
      while (this.cache.size >= 256 || this.cachedCharacters + input.length > 2000000) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) break;
        this.cachedCharacters -= oldest.length; this.cache.delete(oldest);
      }
      this.cache.set(input, count); this.cachedCharacters += input.length;
    }
    return count;
  }
  clip(text: string, budget: number): string {
    if (budget <= 0) return '';
    let end = Math.min(text.length, Math.max(1024, budget * 8));
    let tokens = this.encoder.encode(text.slice(0, end), [], []);
    while (tokens.length <= budget && end < text.length) {
      end = Math.min(text.length, end * 2);
      tokens = this.encoder.encode(text.slice(0, end), [], []);
    }
    if (tokens.length <= budget) return text;
    // Decode may end at a partial UTF-8 character; trim a replacement character at the boundary.
    return decoder.decode(this.encoder.decode(tokens.slice(0, Math.max(0, budget)))).replace(/\uFFFD+$/u, '');
  }
}

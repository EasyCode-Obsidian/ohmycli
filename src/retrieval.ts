/** Identifier tokens plus CJK bigrams make Chinese queries useful without a network embedding call. */
export function searchTerms(query: string, limit = 16): string[] {
  const normalized = query.toLowerCase().normalize('NFKC');
  // Sentence punctuation is not part of an identifier. Internal dots still
  // identify extensions/versions; quoted archive queries bypass this tokenizer.
  const words: string[] = Array.from(normalized.match(/[a-z0-9_./-]{2,}(?:=[a-z0-9_./-]+)?/g) ?? [])
    .map(word=>word.replace(/\.+$/u,'' )).filter(word=>word.length>=2);
  for (const sequence of normalized.match(/[\p{Script=Han}]+/gu) ?? []) {
    if (sequence.length <= 6) words.push(sequence);
    for (let i = 0; i < sequence.length - 1; i++) words.push(sequence.slice(i, i + 2));
  }
  if (!words.length && normalized.trim()) words.push(normalized.trim());
  return [...new Set(words)].slice(0, limit);
}
export function relevance(text: string, terms: string[]): number {
  const value = text.toLowerCase().normalize('NFKC');
  return terms.reduce((score, term) => score + (value.includes(term) ? Math.min(8, term.length) : 0), 0);
}
export function batchRelevance(candidates: string[], terms: string[]): number[] {
  const n = Math.max(1, candidates.length);
  const lowered = candidates.map(c => c.toLowerCase().normalize('NFKC'));
  const frequencies = lowered.map(lower => terms.map(term => {
    // Match split(term)'s non-overlapping count, but stop at the scoring cap.
    if (!term.length) return Math.min(3, lower.length - 1);
    let count = 0, offset = 0;
    while (count < 3) {
      const match = lower.indexOf(term, offset);
      if (match < 0) break;
      count++; offset = match + term.length;
    }
    return count;
  }));
  const df = terms.map((term,i) => frequencies.filter(row => !term.length || row[i]! > 0).length);
  const idfs = df.map(frequency => Math.log(1 + n / (1 + frequency)));
  const weights = terms.map(term => Math.min(6, term.length * 0.8));
  return frequencies.map(counts =>
    terms.reduce((score, term, i) => {
      if (counts[i] === 0 && term.length) return score;
      const idf = idfs[i]!;
      const tf = counts[i]!;
      return score + tf * idf * weights[i]!;
    }, 0),
  );
}
export function searchExcerpt(text: string, terms: string[], length = 700): string {
  const lower = text.toLowerCase();
  const positions = terms.map(term => lower.indexOf(term)).filter(i => i >= 0);
  let match = positions.length ? Math.min(...positions) : 0;
  if (lower.length !== text.length) {
    // Lowercasing can expand a code point (İ -> i + combining dot). Map
    // the matched lowercase offset back before slicing original evidence.
    let original = 0, folded = 0;
    for (const char of text) {
      const width = char.toLowerCase().length;
      if (folded + width > match) break;
      original += char.length; folded += width;
    }
    match = original;
  }
  let start = Math.max(0, match - 100);
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start]!)) start--;
  let end = Math.min(text.length,start + length);
  if (end > start && end < text.length && /[\uD800-\uDBFF]/.test(text[end-1]!)) end--;
  return text.slice(start,end);
}

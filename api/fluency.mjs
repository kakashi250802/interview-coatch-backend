// Fluency from STT word timings: words per minute, filler words, pauses over 2 s.
const FILLERS = new Set(['um', 'uh', 'erm', 'er', 'ah', 'like', 'hmm']);

export function fluency(words = []) {
  if (!Array.isArray(words) || words.length === 0) return { wpm: 0, fillers: 0, longPauses: 0 };
  const clean = words.filter((w) => w && typeof w.w === 'string' && Number.isFinite(w.start) && Number.isFinite(w.end));
  if (clean.length === 0) return { wpm: 0, fillers: 0, longPauses: 0 };
  const seconds = Math.max(1, clean.at(-1).end - clean[0].start);
  let fillers = 0, longPauses = 0;
  clean.forEach((w, i) => {
    if (FILLERS.has(w.w.toLowerCase().replace(/[^a-z]/g, ''))) fillers++;
    if (i > 0 && w.start - clean[i - 1].end > 2) longPauses++;
  });
  return { wpm: Math.round((clean.length / seconds) * 60), fillers, longPauses };
}

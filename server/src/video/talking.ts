/** The rules for which sound counts as someone talking. Apart from the models, so they can be tested. */

/** How sure the classifier is, 0 to 1, about a few seconds of sound. */
export interface Scores { talking: number; singing: number }

/**
 * Lyrics are not the creator's words, so a voice only counts when it's clearly talking. On the test reels
 * narration scored 0.4 to 0.9, also over music, and singing at most 0.2.
 */
const isTalking = (w: Scores | undefined): boolean => w !== undefined && w.talking >= 0.4 && w.singing < 0.2;

/**
 * The stretches of sound in which someone talks, given scores for equally long windows of it. One doubtful
 * window in the middle of talking still counts, so that sentences stay whole.
 */
export function talkingIn(samples: Float32Array, windows: Scores[], rate: number): Float32Array[] {
  const keep = windows.map((w, i) => isTalking(w) || (isTalking(windows[i - 1]) && isTalking(windows[i + 1]) && w.talking >= 0.2 && w.singing < 0.2));
  const size = samples.length / windows.length;
  const stretches: Float32Array[] = [];
  for (let first = 0; first < keep.length; first++) {
    if (!keep[first]) continue;
    let end = first + 1;
    while (keep[end]) end++;
    // Next to a song, the window can hold the song's last or next words. Those end at a quiet moment.
    const from = first === 0 ? 0 : quietest(samples, first * size, (first + 0.5) * size, rate);
    const to = end === keep.length ? samples.length : quietest(samples, (end - 0.5) * size, end * size, rate);
    stretches.push(samples.subarray(from, to));
    first = end;
  }
  return stretches;
}

/** Cuts a long stretch of sound at its quietest moments, so that words stay whole. */
export function shorterThan(samples: Float32Array, max: number, rate: number): Float32Array[] {
  if (samples.length <= max) return [samples];
  const cut = quietest(samples, max * 0.6, max, rate);
  return [samples.subarray(0, cut), ...shorterThan(samples.subarray(cut), max, rate)];
}

/** The middle of the quietest 0.3 seconds between two moments. */
function quietest(samples: Float32Array, from: number, to: number, rate: number): number {
  const half = Math.round(rate * 0.15);
  let [best, least] = [Math.round(from), Infinity];
  for (let at = Math.round(from) + half; at <= to - half; at += Math.round(rate / 10)) {
    let loudness = 0;
    for (let i = at - half; i < at + half; i++) loudness += samples[i]! ** 2;
    if (loudness < least) [best, least] = [at, loudness];
  }
  return best;
}

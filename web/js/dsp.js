// SPDX-License-Identifier: MPL-2.0
// Pure audio helpers for the LOOM-8 companion: no DOM, no Web Audio, so they run in Node's tests too.

/**
 * Mixes or picks channels of a block of planar audio.
 * @param {Float32Array[]} channels One array per channel, all the same length.
 * @param {string} pick "mix" for the average of channels 1 and 2 (or the only one), or a channel number from "1".
 * @return {Float32Array} The mono block.
 */
export function pickChannel(channels, pick) {
  if (!channels.length) return new Float32Array(0);
  if (pick !== "mix") {
    const c = channels[Math.min(channels.length, Math.max(1, Number(pick))) - 1];
    return Float32Array.from(c);
  }
  if (channels.length === 1) return Float32Array.from(channels[0]);
  const a = channels[0], b = channels[1], out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] + b[i]) / 2;
  return out;
}

/**
 * The largest absolute sample value.
 * @param {ArrayLike<number>} x Samples.
 * @param {number=} from First index.
 * @param {number=} to One past the last index.
 * @return {number} The peak, 0 for silence.
 */
export function peak(x, from = 0, to = x.length) {
  let p = 0;
  for (let i = from; i < to; i++) {
    const a = Math.abs(x[i]);
    if (a > p) p = a;
  }
  return p;
}

/**
 * RMS level per hop of `hop` samples.
 * @param {ArrayLike<number>} x Samples.
 * @param {number} hop Samples per frame.
 * @param {number=} from First sample.
 * @param {number=} to One past the last sample.
 * @return {Float32Array} One RMS value per frame.
 */
export function rmsFrames(x, hop, from = 0, to = x.length) {
  const n = Math.max(0, Math.ceil((to - from) / hop)), out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const s = from + k * hop, e = Math.min(to, s + hop);
    let acc = 0;
    for (let i = s; i < e; i++) acc += x[i] * x[i];
    out[k] = Math.sqrt(acc / Math.max(1, e - s));
  }
  return out;
}

/**
 * Where the sound starts and ends, against the recording's own noise floor (a mic or a USB input is never silent):
 * frames of 5 ms louder than 12 dB above the floor (the quietest tenth of the frames), and at least 50 dB below the
 * peak (at most 20 dB below, so a noisy take still trims its quiet ends).
 * @param {ArrayLike<number>} x Samples.
 * @param {number} sr Sample rate in Hz.
 * @param {{padMs?: number}=} opts Padding kept around the sound (default 5 ms).
 * @return {[number, number]} [start, end) in samples; the whole range when it is all silence.
 */
export function soundBounds(x, sr, { padMs = 5 } = {}) {
  const hop = Math.max(1, Math.round(0.005 * sr)), r = rmsFrames(x, hop);
  if (!r.length) return [0, x.length];
  let top = 0;
  for (const v of r) if (v > top) top = v;
  if (!(top > 0)) return [0, x.length];
  const sorted = Float32Array.from(r).sort(), floor = sorted[Math.floor(sorted.length * 0.1)];
  const thr = Math.min(top * Math.pow(10, -20 / 20), Math.max(floor * 4, top * Math.pow(10, -50 / 20)));
  let s = 0, e = r.length - 1;
  while (s < r.length && r[s] <= thr) s++;
  while (e > s && r[e] <= thr) e--;
  if (s >= r.length) return [0, x.length];
  const pad = Math.round((padMs / 1000) * sr);
  return [Math.max(0, s * hop - pad), Math.min(x.length, (e + 1) * hop + pad)];
}

/**
 * The hits in a stretch of audio (where the energy of its rising edges jumps), for slicing breaks and drum loops.
 * @param {ArrayLike<number>} x Samples.
 * @param {number} sr Sample rate in Hz.
 * @param {{from?: number, to?: number, sensitivity?: number, minGapMs?: number, max?: number}=} opts The stretch,
 *     sensitivity 0..1 (default 0.5: higher finds softer hits), the shortest slice (default 60 ms) and the most
 *     slices (default 32, LOOM-8's).
 * @return {number[]} Slice starts in samples, ascending, the stretch's start first.
 */
export function detectOnsets(x, sr, { from = 0, to = x.length, sensitivity = 0.5, minGapMs = 60, max = 32 } = {}) {
  const hop = Math.max(1, Math.round(0.005 * sr)), n = Math.floor((to - from) / hop);
  if (n < 3) return [from];
  // the energy of the first difference (it weighs the highs, where hits are), in dB, per frame
  const l = new Float64Array(n);
  let top = -Infinity;
  for (let k = 0; k < n; k++) {
    const s = from + k * hop;
    let acc = 0;
    for (let i = Math.max(1, s); i < s + hop; i++) { const d = x[i] - x[i - 1]; acc += d * d; }
    l[k] = 10 * Math.log10(acc / hop + 1e-12);
    if (l[k] > top) top = l[k];
  }
  // how much each frame rises over the two before it
  const rise = new Float64Array(n);
  for (let k = 2; k < n; k++) rise[k] = Math.max(0, l[k] - Math.max(l[k - 1], l[k - 2]));
  // a hit: a frame rising `delta` dB over the two before it (and over its neighbourhood's usual rise), no quieter than
  // `range` dB under the loudest frame. Sensitivity widens both: 0 = only the main hits, 1 = ghost notes too
  const s = Math.max(0, Math.min(1, sensitivity)), delta = 10 - 6 * s, w = 10, floorDb = top - (15 + 30 * s);
  const peaks = [];
  for (let k = 2; k < n; k++) {
    if (rise[k] < delta || l[k] < floorDb || rise[k] < rise[k - 1] || (k + 1 < n && rise[k] < rise[k + 1])) continue;
    const near = [];
    for (let j = Math.max(2, k - w); j <= Math.min(n - 1, k + w); j++) near.push(rise[j]);
    near.sort((a, b) => a - b);
    if (rise[k] - near[near.length >> 1] < delta) continue;
    peaks.push({ at: from + Math.max(0, k - 1) * hop, strength: rise[k] });
  }
  // the shortest slice: of two hits too close, the stronger
  const gap = Math.round((minGapMs / 1000) * sr), kept = [];
  for (const p of peaks) {
    const last = kept[kept.length - 1];
    if (last && p.at - last.at < gap) { if (p.strength > last.strength) kept[kept.length - 1] = p; continue; }
    kept.push(p);
  }
  let hits = kept.filter((p) => p.at - from >= gap && to - p.at >= gap);
  if (hits.length > max - 1) hits = [...hits].sort((a, b) => b.strength - a.strength).slice(0, max - 1);
  return [from, ...hits.map((p) => p.at).sort((a, b) => a - b)];
}

/**
 * Even slice starts.
 * @param {number} from The stretch's start.
 * @param {number} to One past its end.
 * @param {number} count How many slices.
 * @return {number[]} Slice starts in samples, ascending.
 */
export function evenSlices(from, to, count) {
  return Array.from({ length: count }, (_, k) => from + Math.floor((k * (to - from)) / count));
}

/**
 * The fundamental frequency of a sound (the YIN method on its loudest stretch).
 * @param {ArrayLike<number>} x Samples.
 * @param {number} sr Sample rate in Hz.
 * @param {{minHz?: number, maxHz?: number}=} opts The range to look in (default 40 to 2000 Hz).
 * @return {?number} The frequency in Hz, or null when the sound has no clear pitch.
 */
export function detectPitch(x, sr, { minHz = 40, maxHz = 2000 } = {}) {
  const tauMin = Math.max(2, Math.floor(sr / maxHz)), tauMax = Math.floor(sr / minHz);
  const want = Math.min(x.length, Math.max(3 * tauMax, Math.round(0.1 * sr)));
  if (want < 2 * tauMax + 64) return null;
  // the loudest stretch, in blocks of a tenth of the window
  const blk = Math.max(1, Math.floor(want / 10));
  let best = 0, at = 0;
  for (let s = 0; s + want <= x.length; s += blk) {
    let e = 0;
    for (let i = s; i < s + want; i += 4) e += x[i] * x[i];
    if (e > best) { best = e; at = s; }
  }
  if (!(best > 0)) return null;
  const w = want - tauMax, d = new Float64Array(tauMax + 1);
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0;
    for (let j = 0; j < w; j++) {
      const v = x[at + j] - x[at + j + tau];
      sum += v * v;
    }
    d[tau] = sum;
  }
  // the cumulative mean normalised difference, and its first dip under the threshold
  const c = new Float64Array(tauMax + 1);
  c[0] = 1;
  let run = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    run += d[tau];
    c[tau] = run > 0 ? (d[tau] * tau) / run : 1;
  }
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (c[t] < 0.15) {
      while (t + 1 <= tauMax && c[t + 1] < c[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) return null;
  // parabolic interpolation around the dip
  let tf = tau;
  if (tau > 1 && tau < tauMax) {
    const a = c[tau - 1], b = c[tau], g = c[tau + 1], den = a - 2 * b + g;
    if (den !== 0) tf = tau + (a - g) / (2 * den);
  }
  return sr / tf;
}

/**
 * The nearest MIDI note to a frequency.
 * @param {number} hz Frequency in Hz.
 * @return {number} MIDI note 0..127 (A4 = 440 Hz = 69).
 */
export function midiFromHz(hz) {
  return Math.max(0, Math.min(127, Math.round(69 + 12 * Math.log2(hz / 440))));
}

/**
 * A fixed-size buffer that keeps the most recent samples (the "keep the last N seconds" tape).
 */
export class Ring {
  /**
   * @param {number} capacity Samples it keeps.
   */
  constructor(capacity) {
    this.buf = new Float32Array(capacity);
    this.at = 0;
    this.filled = 0;
  }

  /**
   * Adds samples, dropping the oldest ones once full.
   * @param {Float32Array} x Samples to add.
   */
  push(x) {
    const n = this.buf.length;
    let src = x;
    if (src.length > n) src = src.subarray(src.length - n);
    const first = Math.min(src.length, n - this.at);
    this.buf.set(src.subarray(0, first), this.at);
    this.buf.set(src.subarray(first), 0);
    this.at = (this.at + src.length) % n;
    this.filled = Math.min(n, this.filled + src.length);
  }

  /**
   * The most recent samples, oldest first.
   * @param {number=} count How many (default: all it holds).
   * @return {Float32Array} A copy.
   */
  last(count = this.filled) {
    const k = Math.min(count, this.filled), n = this.buf.length, out = new Float32Array(k);
    const start = (this.at - k + n) % n, first = Math.min(k, n - start);
    out.set(this.buf.subarray(start, start + first), 0);
    out.set(this.buf.subarray(0, k - first), first);
    return out;
  }

  /** Forgets everything. */
  clear() {
    this.at = 0;
    this.filled = 0;
  }
}

/**
 * Joins recorded blocks.
 * @param {Float32Array[]} blocks Blocks in order.
 * @return {Float32Array} One array.
 */
export function concat(blocks) {
  const out = new Float32Array(blocks.reduce((a, b) => a + b.length, 0));
  let o = 0;
  for (const b of blocks) { out.set(b, o); o += b.length; }
  return out;
}

/**
 * Min/max pairs for drawing a waveform `width` columns wide.
 * @param {ArrayLike<number>} x Samples.
 * @param {number} width Columns.
 * @return {{min: Float32Array, max: Float32Array}} Each column's lowest and highest sample.
 */
export function envelope(x, width) {
  const min = new Float32Array(width), max = new Float32Array(width);
  for (let c = 0; c < width; c++) {
    const s = Math.floor((c * x.length) / width), e = Math.max(s + 1, Math.floor(((c + 1) * x.length) / width));
    let lo = 0, hi = 0;
    for (let i = s; i < e && i < x.length; i++) {
      if (x[i] < lo) lo = x[i];
      if (x[i] > hi) hi = x[i];
    }
    min[c] = lo;
    max[c] = hi;
  }
  return { min, max };
}

/**
 * Mono samples of a decoded file: channels 1 and 2 averaged (or the only one).
 * @param {Float32Array[]} channels The file's channels.
 * @return {Float32Array} The mono samples.
 */
export function monoOf(channels) {
  return pickChannel(channels, "mix");
}

/**
 * A 16-bit mono WAV file.
 * @param {ArrayLike<number>} x Samples in -1..1.
 * @param {number} sr Sample rate in Hz.
 * @return {Uint8Array} The file's bytes.
 */
export function wavFile(x, sr) {
  const b = new Uint8Array(44 + 2 * x.length), v = new DataView(b.buffer);
  const tag = (o, s) => { for (let i = 0; i < 4; i++) b[o + i] = s.charCodeAt(i); };
  tag(0, "RIFF"); v.setUint32(4, 36 + 2 * x.length, true); tag(8, "WAVE");
  tag(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, 2 * sr, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, "data"); v.setUint32(40, 2 * x.length, true);
  for (let i = 0; i < x.length; i++) v.setInt16(44 + 2 * i, Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))), true);
  return b;
}

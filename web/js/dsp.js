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
 * Where the sound starts and ends: the first and last samples above `db` below the peak, widened by `padMs`.
 * @param {ArrayLike<number>} x Samples.
 * @param {number} sr Sample rate in Hz.
 * @param {{db?: number, padMs?: number}=} opts Threshold below the peak in dB (default -40) and padding (default 10 ms).
 * @return {[number, number]} [start, end) in samples; the whole range when it is all silence.
 */
export function soundBounds(x, sr, { db = -40, padMs = 10 } = {}) {
  const p = peak(x);
  if (!(p > 0)) return [0, x.length];
  const thr = p * Math.pow(10, db / 20), pad = Math.round((padMs / 1000) * sr);
  let s = 0, e = x.length;
  while (s < x.length && Math.abs(x[s]) < thr) s++;
  while (e > s && Math.abs(x[e - 1]) < thr) e--;
  return [Math.max(0, s - pad), Math.min(x.length, e + pad)];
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

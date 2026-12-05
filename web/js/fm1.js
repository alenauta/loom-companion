// SPDX-License-Identifier: MPL-2.0
// The FM-1's sample bank: connect, read, plan the new bank, send it. The bank format and the USB-MIDI protocol are
// upstream's own (app/web/samples/loom_samples.js, fetched by tools/fetch-upstream.sh); this follows what the
// official Samples page does with them (app/web/samples/index.html): the user's samples in order, LOOM-8's own
// sounds (the factory set) kept apart and sent after them, and a whole read after every send.
import * as L from "../vendor/fm1-loom/app/web/samples/loom_samples.js";

export { L };

/**
 * A take's slice starts as LOOM-8 stores them: fractions of 65536 of the sample's length, the first 0, at most 32.
 * @param {?number[]} cuts Slice starts in the take's samples (absolute), or null.
 * @param {number} start The selection's start.
 * @param {number} end The selection's end (exclusive).
 * @return {?number[]} Upstream slice points, or null for none.
 */
export function cutsOfTake(cuts, start, end) {
  if (!cuts || !cuts.length) return null;
  const n = end - start;
  const f = [...new Set(cuts.filter((c) => c >= start && c < end).map((c) => Math.round(((c - start) / n) * 65536)))]
    .filter((v) => v >= 0 && v < 65536).sort((a, b) => a - b);
  if (f[0] !== 0) f.unshift(0);
  return f.length >= 2 ? f.slice(0, L.CUT_MAX) : null;
}

/**
 * A take as a new sample for the bank.
 * @param {{name: string, samples: Float32Array, sr: number, start: number, end: number, root: number, loop: boolean,
 *     bars: number, cuts?: ?number[]}} take The take and its edits.
 * @return {Object} An upstream "new" item ({name, x, sr, loop, root, bars, rate: null, cuts}). A sliced take plays
 *     its slices from F3 up (upstream's LOOP_ROOT), as the factory breaks do.
 */
export function itemOfTake(take) {
  const x = Float64Array.from(take.samples.subarray(take.start, take.end));
  const cuts = cutsOfTake(take.cuts, take.start, take.end);
  return {
    name: L.cleanName(take.name), x, sr: take.sr, loop: take.loop ? [0, x.length - 1] : null,
    root: cuts ? L.LOOP_ROOT : take.root, rootSet: true, bars: take.bars || 0, rate: null, isNew: true,
    takeId: take.id, cuts,
  };
}

/** The FM-1's sample bank, as read and as edited here. */
export class Bank {
  /**
   * @param {{midi?: function(): Promise<MIDIAccess>, fetchFactory?: function(): Promise<Uint8Array>}=} deps How to
   *     reach Web MIDI and LOOM-8's factory sounds (replaced in the tests).
   */
  constructor({ midi, fetchFactory } = {}) {
    this.midiGiven = !!midi;
    this.midi = midi || (() => navigator.requestMIDIAccess({ sysex: true }));
    this.fetchFactory = fetchFactory || (async () => {
      const r = await fetch(new URL("../vendor/factory.bin", import.meta.url));
      if (!r.ok) throw new Error(`Couldn't fetch LOOM-8's sounds (HTTP ${r.status}).`);
      return new Uint8Array(await r.arrayBuffer());
    });
    this.link = null;
    this.firmware = "";
    this.items = [];          // the user's samples, in order: kept (read back) or new
    this.fset = [];           // LOOM-8's own sounds in the bank
    this.devImg = null;       // the bank as read (null: empty)
    this.readOk = false;
    this.unsure = false;      // a send failed part way: the FM-1's bank may be gone, this list is the only copy
    this.cache = new Map();
    this.factory = null;
    this.removed = false;     // a sample read back, or LOOM-8's sounds, taken out since the last read
  }

  /** @return {number} User slots in use. */
  get count() { return this.items.length; }

  /**
   * Finds the FM-1 running LOOM-8 over USB MIDI.
   * @return {Promise<void>} Done; throws with what to tell the user when there is none.
   */
  async connect() {
    if (typeof navigator !== "undefined" && !navigator.requestMIDIAccess && !this.midiGiven) {
      throw new Error("This browser can't talk to MIDI devices. On iPhone use MIDIWeb Browser; elsewhere Chrome or Edge.");
    }
    let access;
    try { access = await this.midi(); } catch (_) {
      throw new Error("MIDI with SysEx was not allowed. Allow MIDI for this site, then try again.");
    }
    this.link = null;
    const res = await L.seekLink(access);
    if (!res.link) throw new Error(L.notFound(res, "this app"));
    this.link = res.link;
  }

  /**
   * Reads the whole bank (all of it, or it throws and nothing is taken over).
   * @param {function(number): void=} onPart Progress, 0..1.
   * @return {Promise<void>} Done.
   */
  async read(onPart) {
    if (!this.link) await this.connect();
    this.readOk = false;
    const img = await L.readBank(this.link, onPart);
    const kept = img ? L.keptOf(img) : [];
    this.items = kept.filter((it) => !L.isFactory(it));
    this.fset = kept.filter(L.isFactory);
    this.devImg = img;
    this.readOk = true;
    this.unsure = false;
    this.removed = false;
  }

  /**
   * Adds a take after the user's samples.
   * @param {Object} take A take (see itemOfTake).
   * @return {Object} The new item.
   */
  add(take) {
    if (this.items.length >= L.BANK_N) throw new Error(`The FM-1 holds ${L.BANK_N} samples: remove one first.`);
    const it = itemOfTake(take);
    this.items.push(it);
    return it;
  }

  /**
   * Removes a sample from the list (sent with the next Send).
   * @param {number} i Its place.
   */
  remove(i) {
    const [it] = this.items.splice(i, 1);
    if (it && !it.isNew) this.removed = true;
  }

  /**
   * The bank these samples make.
   * @param {?number} rate The rate for new samples, or null for the highest that fits.
   * @return {{img: ?Uint8Array, chose: ?number, used: number, err?: string}} The image (null: an empty bank), the
   *     rate chosen and the data bytes it takes; or `err` when it can't be made.
   */
  plan(rate = null) {
    const all = [...this.items, ...this.fset];
    if (!all.length) return { img: null, chose: null, used: 0 };
    try {
      const { img, chose } = L.build(all, rate, this.cache);
      return { img, chose, used: img.length - L.BANK_HDR };
    } catch (e) {
      return { img: null, chose: null, used: 0, err: e.message };
    }
  }

  /** @return {boolean} Whether there's something new to send. */
  get dirty() { return this.unsure || this.items.some((it) => it.isNew) || this.removed; }

  /**
   * Sends the planned bank, after saving what the FM-1 holds; then reads it back.
   * @param {?number} rate As for plan.
   * @param {{onPart?: function(number): void, backup?: function(Uint8Array, Object): Promise<void>}=} opts Progress,
   *     and where to save the bank before it is replaced.
   * @return {Promise<void>} Done; throws with what to tell the user.
   */
  async send(rate, { onPart, backup } = {}) {
    if (!this.readOk && !this.unsure) throw new Error("Read the FM-1's samples first.");
    const p = this.plan(rate);
    if (p.err) throw new Error(p.err);
    if (!this.link || this.unsure) await this.connect();
    if (backup && this.devImg && !this.unsure) {
      await backup(this.devImg, { samples: this.items.filter((it) => !it.isNew).length, factory: this.fset.length > 0 });
    }
    try {
      this.unsure = true;
      await L.sendBank(this.link, p.img, onPart);
      this.unsure = false;
    } catch (e) {
      throw new Error(`${e.message} Your samples are still here, but may be gone from the FM-1. Check the cable and press Send again.`);
    }
    this.removed = false;
    await this.read();
  }

  /**
   * Writes a saved bank back (a backup), then reads it.
   * @param {Uint8Array} img A bank image as read.
   * @param {function(number): void=} onPart Progress.
   * @return {Promise<void>} Done.
   */
  async restore(img, onPart) {
    if (!this.link) await this.connect();
    const again = L.build(L.keptOf(img)).img;         // (the same bytes upstream's page would send)
    this.unsure = true;
    await L.sendBank(this.link, again, onPart);
    this.unsure = false;
    await this.read();
  }

  /** Leaves LOOM-8's own sounds out of the next Send (their room for the user's samples). */
  leaveOutFactory() { this.fset = []; this.removed = true; }

  /**
   * Puts LOOM-8's own sounds back, making the user's samples smaller if they don't fit beside them.
   * @return {Promise<{cap: number, changed: string[]}>} The rate samples were put at (0: none) and which.
   */
  async addFactory() {
    if (!this.factory) this.factory = L.factoryOf(await this.fetchFactory());
    if (this.items.some((it) => it.isNew)) throw new Error("Send or remove the new samples first, then add LOOM-8's sounds.");
    const r = L.makeRoom([...this.items, ...this.fset], this.factory);
    if (!r) throw new Error("Your samples take too much room for LOOM-8's sounds, even at 11 kHz. Remove some first.");
    this.items = r.items.filter((it) => !L.isFactory(it));
    this.fset = r.items.filter(L.isFactory);
    this.removed = true;
    return { cap: r.cap, changed: r.changed };
  }

  /**
   * Length and rate of a sample as it will be stored.
   * @param {Object} it An item.
   * @param {?number} rate The plan's rate for new samples.
   * @return {{seconds: number, rate: number}} What to show.
   */
  static facts(it, rate) {
    const r = it.adpcm || it.s ? it.rate : it.rate || rate || 22050;
    const n = it.adpcm ? it.n : it.s ? it.s.length : L.lengthAt(it.x.length, it.sr, r);
    return { seconds: n / r, rate: r };
  }
}

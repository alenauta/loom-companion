// SPDX-License-Identifier: MPL-2.0
// A take's waveform with its start and end handles: drag a handle (or tap near one) to trim.
import { envelope } from "./dsp.js";

/** The waveform editor on a canvas. */
export class WaveView {
  /**
   * @param {HTMLCanvasElement} canvas Where to draw.
   * @param {function(number, number): void} onChange Called with the new [start, end) while a handle moves.
   */
  constructor(canvas, onChange) {
    this.canvas = canvas;
    this.onChange = onChange;
    this.x = new Float32Array(0);
    this.start = 0;
    this.end = 0;
    this.head = -1;
    this.drag = null;
    canvas.addEventListener("pointerdown", (ev) => this.down(ev));
    canvas.addEventListener("pointermove", (ev) => this.move(ev));
    canvas.addEventListener("pointerup", () => { this.drag = null; });
    canvas.addEventListener("pointercancel", () => { this.drag = null; });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  /**
   * Shows samples and a selection.
   * @param {Float32Array} x The take's samples.
   * @param {number} start Selection start.
   * @param {number} end Selection end (exclusive).
   */
  set(x, start, end) {
    this.x = x;
    this.start = start;
    this.end = end;
    this.env = null;
    this.draw();
  }

  /**
   * Moves the play head.
   * @param {number} at Sample index, or -1 to hide it.
   */
  setHead(at) {
    this.head = at;
    this.draw();
  }

  /**
   * The sample under a pointer.
   * @param {PointerEvent} ev The event.
   * @return {number} The sample index.
   */
  sampleAt(ev) {
    const r = this.canvas.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
    return Math.round(f * this.x.length);
  }

  /**
   * Starts dragging the nearer handle.
   * @param {PointerEvent} ev The event.
   */
  down(ev) {
    if (!this.x.length) return;
    const s = this.sampleAt(ev);
    this.drag = Math.abs(s - this.start) <= Math.abs(s - this.end) ? "start" : "end";
    this.canvas.setPointerCapture(ev.pointerId);
    this.move(ev);
  }

  /**
   * Moves the handle being dragged.
   * @param {PointerEvent} ev The event.
   */
  move(ev) {
    if (!this.drag) return;
    const s = this.sampleAt(ev), minLen = 64;
    if (this.drag === "start") this.start = Math.max(0, Math.min(s, this.end - minLen));
    else this.end = Math.min(this.x.length, Math.max(s, this.start + minLen));
    this.draw();
    this.onChange(this.start, this.end);
  }

  /** Draws the waveform, the selection and the handles. */
  draw() {
    const c = this.canvas, dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(c.clientWidth * dpr)), h = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; this.env = null; }
    const g = c.getContext("2d"), css = getComputedStyle(c);
    g.clearRect(0, 0, w, h);
    if (!this.x.length) return;
    if (!this.env || this.env.min.length !== w) this.env = envelope(this.x, w);
    const xs = (i) => (i / this.x.length) * w, mid = h / 2;
    g.fillStyle = css.getPropertyValue("--sel") || "rgba(255,160,60,.18)";
    g.fillRect(xs(this.start), 0, xs(this.end) - xs(this.start), h);
    g.fillStyle = css.getPropertyValue("--wave") || "#ccc";
    for (let col = 0; col < w; col++) {
      const lo = this.env.min[col], hi = this.env.max[col];
      g.fillRect(col, mid - hi * mid, 1, Math.max(1, (hi - lo) * mid));
    }
    g.fillStyle = css.getPropertyValue("--handle") || "#f80";
    for (const at of [this.start, this.end]) g.fillRect(xs(at) - dpr, 0, 2 * dpr, h);
    if (this.head >= 0) {
      g.fillStyle = css.getPropertyValue("--head") || "#fff";
      g.fillRect(xs(this.head), 0, dpr, h);
    }
  }
}

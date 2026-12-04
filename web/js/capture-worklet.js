// SPDX-License-Identifier: MPL-2.0
// Passes the input's audio, all its channels, to the page in blocks of about 2048 frames.

class Capture extends AudioWorkletProcessor {
  /** Sets up the block being filled. */
  constructor() {
    super();
    this.blocks = [];
    this.frames = 0;
  }

  /**
   * Copies each render quantum of the input and posts about 2048 frames at a time.
   * @param {Float32Array[][]} inputs The node's inputs: one, with its channels.
   * @return {boolean} true: keep running.
   */
  process(inputs) {
    const chs = inputs[0];
    if (chs && chs.length && chs[0].length) {
      this.blocks.push(chs.map((c) => c.slice()));
      this.frames += chs[0].length;
      if (this.frames >= 2048) {
        const n = chs.length, out = [];
        for (let c = 0; c < n; c++) {
          const a = new Float32Array(this.frames);
          let o = 0;
          for (const b of this.blocks) { if (b[c]) a.set(b[c], o); o += b[0].length; }
          out.push(a);
        }
        this.port.postMessage(out, out.map((a) => a.buffer));
        this.blocks = [];
        this.frames = 0;
      }
    }
    return true;
  }
}

registerProcessor("loom-capture", Capture);

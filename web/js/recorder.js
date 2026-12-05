// SPDX-License-Identifier: MPL-2.0
// Recording from an audio input (the phone's mic, a USB interface, or the FM-1's own USB audio): takes on demand,
// and a running tape of the last seconds.
import { Ring, concat, peak, pickChannel } from "./dsp.js";

/**
 * The audio inputs the browser offers (their names show once the microphone is allowed).
 * @return {Promise<Array<{id: string, label: string}>>} The inputs.
 */
export async function audioInputs() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === "audioinput").map((d, i) => ({ id: d.deviceId, label: d.label || `Input ${i + 1}` }));
}

/**
 * Asks iOS (WebKit 17+) for an audio mode: "play-and-record" to capture (it routes playback to the earpiece, as in
 * a call), "playback" for the loudspeaker, "auto" to let the browser pick. Does nothing where it isn't offered.
 * @param {string} type The Audio Session API type.
 */
export function audioMode(type) {
  if (!navigator.audioSession) return;
  try { navigator.audioSession.type = type; } catch (_) { /* not allowed here */ }
}

/** One open input: its level, a tape of the last seconds, and takes. */
export class Recorder {
  /**
   * @param {{keepSeconds?: number, onLevel?: function(number): void}=} opts The tape's length and a level callback.
   */
  constructor({ keepSeconds = 30, onLevel = () => {} } = {}) {
    this.keepSeconds = keepSeconds;
    this.onLevel = onLevel;
    this.ctx = null;
    this.stream = null;
    this.ring = null;
    this.blocks = null;
    this.pick = "mix";
    this.channels = 0;
  }

  /** @return {boolean} Whether an input is open. */
  get isOpen() { return !!this.ctx; }

  /** @return {boolean} Whether a take is being recorded. */
  get isRecording() { return !!this.blocks; }

  /** @return {number} The sample rate of what it records. */
  get rate() { return this.ctx ? this.ctx.sampleRate : 0; }

  /** @return {number} Seconds the tape holds now. */
  get tapeSeconds() { return this.ring ? this.ring.filled / this.rate : 0; }

  /**
   * Opens an input (call from a tap: browsers start audio only then). If the browser hands over another input than
   * the one asked for (iOS keeps one input for the whole phone and may not switch), it closes and asks once more.
   * @param {string=} deviceId The input's id, or "" for the default one.
   * @return {Promise<{asked: string, got: string, label: string}>} What was asked for and what opened; throws when
   *     the input is refused.
   */
  async open(deviceId = "") {
    let r = await this.openOnce(deviceId);
    if (deviceId && r.got && r.got !== deviceId) {
      this.close();
      await new Promise((ok) => setTimeout(ok, 300));
      r = await this.openOnce(deviceId);
    }
    return r;
  }

  /**
   * One attempt at opening an input.
   * @param {string} deviceId The input's id, or "".
   * @return {Promise<{asked: string, got: string, label: string}>} What opened.
   */
  async openOnce(deviceId) {
    this.close();
    // (iOS: a page inside an app gets the app's audio session; a playback-only one refuses capture. WebKit 17+ lets
    // the page ask for recording. Harmless where it's missing or ignored)
    audioMode("play-and-record");
    // what to ask for, most to least specific: some browsers refuse a many-channel USB device (the FM-1 offers ten)
    // under extra constraints, so each refusal tries with fewer
    const tries = [
      { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } },
      { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      {},
    ];
    let lastErr = null;
    this.attempts = [];
    for (const base of tries) {
      const audio = { ...base };
      if (deviceId) audio.deviceId = { exact: deviceId };
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio });
        this.attempts.push(`ok with ${JSON.stringify(base)}`);
        break;
      } catch (e) {
        lastErr = e;
        this.attempts.push(`${e.name}: ${e.message} with ${JSON.stringify(base)}`);
        if (e.name === "NotAllowedError" || /audio ?session|audio capture/i.test(e.message || "")) break;
      }
    }
    if (!this.stream) throw lastErr;
    const track = this.stream.getAudioTracks()[0];
    const settings = track?.getSettings?.() || {};
    this.settings = settings;
    // the audio engine at the input's own rate (the FM-1 sends 44.1 kHz; a phone's engine defaults to 48 kHz, and
    // some browsers refuse to connect an input at another rate)
    const Ctx = window.AudioContext || window.webkitAudioContext;
    try {
      this.ctx = settings.sampleRate ? new Ctx({ latencyHint: "interactive", sampleRate: settings.sampleRate }) : new Ctx({ latencyHint: "interactive" });
    } catch (_) {
      this.ctx = new Ctx({ latencyHint: "interactive" });
    }
    await this.ctx.resume();
    let src;
    try {
      src = this.ctx.createMediaStreamSource(this.stream);
    } catch (e) {                                     // (a rate the engine can't take: the default engine, once more)
      this.attempts.push(`createMediaStreamSource at ${this.ctx.sampleRate} Hz: ${e.name}: ${e.message}`);
      this.ctx.close();
      this.ctx = new Ctx({ latencyHint: "interactive" });
      await this.ctx.resume();
      src = this.ctx.createMediaStreamSource(this.stream);
    }
    this.channels = Math.max(1, settings.channelCount || src.channelCount || 1);
    this.ring = new Ring(Math.round(this.keepSeconds * this.ctx.sampleRate));
    const sink = this.ctx.createGain();
    sink.gain.value = 0;                              // (the graph runs only when it reaches the output: silently)
    sink.connect(this.ctx.destination);
    if (this.ctx.audioWorklet) {
      await this.ctx.audioWorklet.addModule(new URL("./capture-worklet.js", import.meta.url));
      const node = new AudioWorkletNode(this.ctx, "loom-capture", {
        numberOfInputs: 1, numberOfOutputs: 1, channelCount: this.channels, channelCountMode: "explicit",
        channelInterpretation: "discrete",
      });
      node.port.onmessage = (ev) => this.take(ev.data);
      src.connect(node).connect(sink);
      this.node = node;
    } else {                                          // (older WebKit: no worklets)
      const node = this.ctx.createScriptProcessor(4096, this.channels, 1);
      node.onaudioprocess = (ev) => {
        const b = ev.inputBuffer, chs = [];
        for (let c = 0; c < b.numberOfChannels; c++) chs.push(b.getChannelData(c).slice());
        this.take(chs);
      };
      src.connect(node).connect(sink);
      this.node = node;
    }
    this.src = src;
    this.label = (track && track.label) || "";
    return { asked: deviceId, got: settings.deviceId || "", label: this.label };
  }

  /**
   * A block from the input: into the tape, the take if one is running, and the level meter.
   * @param {Float32Array[]} chs The block's channels.
   */
  take(chs) {
    const mono = pickChannel(chs, this.pick);
    this.ring.push(mono);
    if (this.blocks) this.blocks.push(mono);
    this.onLevel(peak(mono));
  }

  /** Starts a take. */
  start() { this.blocks = []; }

  /**
   * Ends the take.
   * @return {Float32Array} Its samples (mono, at `rate`).
   */
  stop() {
    const x = concat(this.blocks || []);
    this.blocks = null;
    return x;
  }

  /**
   * The tape's last seconds.
   * @param {number} seconds How many.
   * @return {Float32Array} The samples (as many as it has).
   */
  grab(seconds) { return this.ring ? this.ring.last(Math.round(seconds * this.rate)) : new Float32Array(0); }

  /** Closes the input. */
  close() {
    if (this.stream) for (const t of this.stream.getTracks()) t.stop();
    if (this.ctx) this.ctx.close();
    this.stream = this.ctx = this.node = this.src = this.ring = this.blocks = null;
    this.channels = 0;
    audioMode("auto");
  }
}

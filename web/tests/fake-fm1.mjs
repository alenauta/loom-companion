// SPDX-License-Identifier: MPL-2.0
// A simulated FM-1 running LOOM-8 behind a fake Web MIDI, for the app's FM-1 code with upstream's own bank and
// protocol code (as app/samples.c answers: the screen reader's HELLO, then INFO 15, READ 17, BEGIN 11, WRITE 12,
// HDR 16, END 13, ERASE 14, PING 25; the header keeps only its used entries; a sector is erased on its first page).
import { L } from "../js/fm1.js";

/** A MIDI input port: listeners and onmidimessage, as Web MIDI has them. */
export class FakeInput {
  /**
   * @param {string} id Port id.
   * @param {string} name Port name.
   */
  constructor(id, name) {
    Object.assign(this, { id, name, state: "connected", onmidimessage: null, ears: new Set() });
  }

  /** @return {Promise<void>} Opened. */
  async open() {}

  /**
   * @param {string} _type "midimessage".
   * @param {function(Object): void} f The listener.
   */
  addEventListener(_type, f) { this.ears.add(f); }

  /**
   * @param {string} _type "midimessage".
   * @param {function(Object): void} f The listener.
   */
  removeEventListener(_type, f) { this.ears.delete(f); }

  /**
   * Delivers a message a moment later, as a device's answer.
   * @param {number[]} bytes The message.
   */
  deliver(bytes) {
    const ev = { data: Uint8Array.from(bytes) };
    setTimeout(() => { if (this.onmidimessage) this.onmidimessage(ev); for (const f of this.ears) f(ev); }, 1);
  }
}

/** A MIDI output port that hands what is sent to a device. */
export class FakeOutput {
  /**
   * @param {string} id Port id.
   * @param {string} name Port name.
   * @param {{receive: function(number[]): void}} device What gets the messages.
   */
  constructor(id, name, device) { Object.assign(this, { id, name, state: "connected", device }); }

  /** @return {Promise<void>} Opened. */
  async open() {}

  /** @param {ArrayLike<number>} bytes A message. */
  send(bytes) { this.device.receive(Array.from(bytes)); }
}

/** A loopback (a DAW's MIDI through): everything comes back as it went. */
export class Loopback {
  /** @param {FakeInput} input Where it comes back. */
  constructor(input) { this.input = input; }

  /** @param {number[]} msg A message. */
  receive(msg) { this.input.deliver(msg); }
}

/** The FM-1 running LOOM-8. */
export class FakeFM1 {
  /**
   * @param {FakeInput} input Where its answers go.
   * @param {?Uint8Array} image The bank it holds.
   * @param {string=} firmware Its name and version.
   */
  constructor(input, image = null, firmware = "LOOM-8 0.20.1") {
    this.input = input;
    this.firmware = firmware;
    this.bank = new Uint8Array(L.BANK_SIZE).fill(0xff);
    if (image) this.bank.set(image);
    this.open = false;
    this.staged = null;
    this.log = [];
  }

  /** @return {number} Its entry count. */
  count() { const h = L.parseHeader(this.bank.subarray(0, L.BANK_HDR)); return h ? h.count : 0; }

  /** @param {number[]} msg A message from the host. */
  receive(msg) {
    if (msg[1] === 0x7d && msg[2] === 0x53 && msg[3] === 0x52 && msg[4] === 1) {
      const name = [...this.firmware].map((c) => c.charCodeAt(0));
      this.input.deliver([0xf0, 0x7d, 0x53, 0x52, 1, 1, ...name, 0, 0xf7]);
      return;
    }
    if (msg[1] !== 0x7d || msg[2] !== 0x46 || msg[3] !== 0x4c) return;
    const cmd = msg[4], a = msg.slice(5, -1), r = this.answer(cmd, a);
    this.log.push(cmd);
    if (r) this.input.deliver([0xf0, 0x7d, 0x46, 0x4c, cmd, ...r, 0xf7]);
  }

  /**
   * One command's answer.
   * @param {number} cmd The command.
   * @param {number[]} a Its arguments.
   * @return {?number[]} The answer's data.
   */
  answer(cmd, a) {
    const off = (i) => a[i] | (a[i + 1] << 7) | (a[i + 2] << 14);
    if (cmd === 25) return [0];
    if (cmd === 15) return [2, 72, 1, 0, 0, this.count(), 0, 0];
    if (cmd === 17) {
      const o = off(1), n = a[4] | (a[5] << 7);
      if (this.open) return [0, ...a.slice(1, 4), 4];
      return [0, ...a.slice(1, 4), 0, ...L.pack7(this.bank.subarray(o, o + n))];
    }
    if (cmd === 11) { this.open = true; this.staged = new Uint8Array(L.BANK_HDR); this.bank.fill(0xff, 0, 0x1000); return [0, 0]; }
    if (cmd === 12) {
      const o = off(1), d = L.unpack7(a.slice(4));
      if (!this.open) return [0, ...a.slice(1, 4), 4];
      if ((o & 0xfff) === 0) this.bank.fill(0xff, o, o + 0x1000);
      this.bank.set(d.subarray(0, 256), o);
      return [0, ...a.slice(1, 4), 0];
    }
    if (cmd === 16) {
      if (a[1] === 0) this.staged = new Uint8Array(L.BANK_HDR);
      this.staged.set(L.unpack7(a.slice(2)).subarray(0, 320), a[1] * 320);
      return [0, a[1], 0];
    }
    if (cmd === 13) {
      const h = L.parseHeader(this.staged);
      this.open = false;
      if (!h || L.crc32(this.bank.subarray(L.BANK_HDR, L.BANK_HDR + h.dataLen)) !== h.crc) return [0, 6];
      const used = 64 + h.count * 40;
      this.bank.fill(0xff, 0, L.BANK_HDR);
      this.bank.set(this.staged.subarray(0, used));
      return [0, 0];
    }
    if (cmd === 14) { this.bank.fill(0xff); return [0, 0]; }
    return null;
  }
}

/**
 * A Web MIDI access with a loopback, a Bluetooth port and an FM-1.
 * @param {?Uint8Array} image The FM-1's bank.
 * @return {{access: Object, fm1: FakeFM1}} The access and the device.
 */
export function makeAccess(image = null) {
  const inputs = new Map(), outputs = new Map();
  const iac = new FakeInput("i1", "IAC Driver Bus 1");
  inputs.set("i1", iac);
  outputs.set("o1", new FakeOutput("o1", "IAC Driver Bus 1", new Loopback(iac)));
  const bt = new FakeInput("i2", "LOOM-8 FM-1 Bluetooth");
  inputs.set("i2", bt);
  outputs.set("o2", new FakeOutput("o2", "LOOM-8 FM-1 Bluetooth", { receive: () => { throw new Error("Bluetooth used"); } }));
  const usb = new FakeInput("i3", "SMC-PAD");           // (the name a host kept for the port: see the README)
  const fm1 = new FakeFM1(usb, image);
  inputs.set("i3", usb);
  outputs.set("o3", new FakeOutput("o3", "SMC-PAD", fm1));
  return { access: { inputs, outputs }, fm1 };
}

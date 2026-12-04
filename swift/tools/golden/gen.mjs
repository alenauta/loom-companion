// SPDX-License-Identifier: MPL-2.0
// Golden fixtures for LoomKit's tests, made by the upstream browser code itself (app/web/samples/loom_samples.js):
// LoomKit's Swift port must give the same bytes (integer paths) or the same values within a rounding (float paths).
//   UPSTREAM=~/code/fm1-loom-upstream node tools/golden/gen.mjs Tests/LoomKitTests/Fixtures
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const UP = resolve(process.env.UPSTREAM || join(homedir(), "code/fm1-loom-upstream"));
const OUT = resolve(process.argv[2] || "Tests/LoomKitTests/Fixtures");
const L = await import(pathToFileURL(join(UP, "app/web/samples/loom_samples.js")).href);
const commit = execFileSync("git", ["-C", UP, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
let nfile = 0;
const bin = (prefix, bytes) => {
  const name = `${prefix}_${nfile++}.bin`;
  writeFileSync(join(OUT, name), Buffer.from(bytes.buffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : Uint8Array.from(bytes)));
  return name;
};
const f64 = (p, a) => bin(p, Float64Array.from(a));
const i16 = (p, a) => bin(p, Int16Array.from(a));
const u8 = (p, a) => bin(p, Uint8Array.from(a));

let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 8) / 16777216 - 0.5; };
const tone = (n, k, amp = 20000, noise = 4000) => {
  const s = new Int16Array(n);
  for (let i = 0; i < n; i++) s[i] = Math.round(amp * Math.sin(i * (0.01 + k * 0.003)) + noise * rnd());
  return s;
};
// (float inputs are float32 values, stored as float32: the files stay small and the values exact)
const floats = (n, k) => Float64Array.from({ length: n }, (_, i) => Math.fround(0.6 * Math.sin(i * (0.02 + 0.007 * k)) + 0.25 * Math.sin(i * 0.31) + 0.1 * rnd()));
const f32 = (p, a) => bin(p, Float32Array.from(a));

const M = { upstream: commit };

// pack7, CRC-32
M.pack7 = [0, 1, 6, 7, 8, 13, 14, 15, 224, 256, 320].map((n) => {
  const b = Uint8Array.from({ length: n }, () => Math.floor((rnd() + 0.5) * 256) & 255);
  return { input: u8("p7in", b), packed: u8("p7out", L.pack7(b)) };
});
M.crc32 = [0, 1, 100, 5000].map((n) => {
  const b = Uint8Array.from({ length: n }, () => Math.floor((rnd() + 0.5) * 256) & 255);
  return { input: u8("crcin", b), crc: L.crc32(b) };
});

// IMA ADPCM, both ways
M.ima = [1, 2, 127, 128, 129, 1000, 22050].map((n, k) => {
  const s = tone(n, k, k === 6 ? 32767 : 20000, k === 6 ? 12000 : 4000);   // (k 6: clipping on the way)
  const { adpcm, ck } = L.imaEncode(s);
  return { pcm: i16("imapcm", s), adpcm: u8("imaadpcm", adpcm), checkpoints: bin("imack", ck), decoded: i16("imadec", L.imaDecode(adpcm, n)) };
});

// resampling, emphasis, level, a file at a rate
M.resample = [[44100, 22050], [48000, 16000], [44100, 11025], [22050, 32000], [32000, 32000], [16000, 22050]].map(([sr, to], k) => {
  const x = floats(3000 + 17 * k, k);
  return { x: f32("rsx", x), from: sr, to, out: f64("rsout", L.resample(x, sr, to)), length: L.resampledLength(x.length, sr, to) };
});
M.resampledLength = [[0, 44100, 22050], [1, 44100, 22050], [5, 44100, 11025], [100000, 48000, 16000], [99, 16000, 32000]]
  .map(([n, sr, to]) => ({ n, from: sr, to, length: L.resampledLength(n, sr, to) }));
M.atRate = [[44100, 22050, [100, 2500]], [48000, 11025, null], [22050, 22050, [0, 4999]]].map(([sr, rate, loop], k) => {
  const x = floats(5000, k + 3);
  const r = L.atRate(x, sr, loop, rate);
  return { x: f32("arx", x), from: sr, rate, loop, s: i16("ars", r.s), loopOut: r.loop };
});

// WAV files in
const wavFile = (nch, rate, bits, float, frames, loop) => {
  const bps = bits / 8, dataLen = frames * nch * bps;
  const smpl = loop ? 60 + 8 : 0;
  const b = Buffer.alloc(44 + dataLen + smpl);
  b.write("RIFF", 0); b.writeUInt32LE(36 + dataLen + smpl, 4); b.write("WAVE", 8);
  b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(float ? 3 : 1, 20); b.writeUInt16LE(nch, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * nch * bps, 28); b.writeUInt16LE(nch * bps, 32); b.writeUInt16LE(bits, 34);
  b.write("data", 36); b.writeUInt32LE(dataLen, 40);
  let o = 44;
  for (let f = 0; f < frames; f++) for (let c = 0; c < nch; c++) {
    const v = 0.8 * Math.sin(f * 0.05 * (c + 1)) + 0.1 * rnd();
    if (float) b.writeFloatLE(v, o);
    else if (bits === 8) b.writeUInt8(Math.max(0, Math.min(255, Math.round(v * 127 + 128))), o);
    else if (bits === 16) b.writeInt16LE(Math.round(v * 32000), o);
    else if (bits === 24) b.writeIntLE(Math.round(v * 8000000), o, 3);
    else b.writeInt32LE(Math.round(v * 2e9), o);
    o += bps;
  }
  if (loop) {
    b.write("smpl", o); b.writeUInt32LE(60, o + 4);
    b.writeUInt32LE(1, o + 8 + 28); b.writeUInt32LE(loop[0], o + 8 + 44); b.writeUInt32LE(loop[1], o + 8 + 48);
  }
  return new Uint8Array(b);
};
M.wav = [[1, 44100, 16, false, 1000, [10, 900]], [2, 48000, 16, false, 777, null], [2, 22050, 24, false, 500, null],
  [1, 32000, 32, false, 300, null], [2, 44100, 32, true, 400, [0, 399]], [1, 8000, 8, false, 256, null]].map((spec) => {
  const file = wavFile(...spec);
  const w = L.readWav(file);
  return { file: u8("wav", file), rate: w.rate, x: f64("wavx", w.x), loop: w.loop };
});

// wavetables: a Serum-style file ('clm ' chunk), a plain multiple of 2048, a single cycle
const withClm = (wav, size) => {
  const tag = Buffer.from(`<!>${size} 00000000 wavetable (www.xferrecords.com)`);
  const chunk = Buffer.alloc(8 + tag.length + (tag.length & 1));
  chunk.write("clm ", 0); chunk.writeUInt32LE(tag.length, 4); tag.copy(chunk, 8);
  const b = Buffer.concat([Buffer.from(wav.subarray(0, 12)), chunk, Buffer.from(wav.subarray(12))]);
  b.writeUInt32LE(b.length - 8, 4);
  return new Uint8Array(b);
};
M.wavetable = [[withClm(wavFile(1, 44100, 16, false, 2048 * 5, null), 2048), 16], [wavFile(1, 44100, 32, true, 2048 * 40, null), 16],
  [wavFile(1, 44100, 16, false, 600, null), 16], [withClm(wavFile(1, 44100, 16, false, 1024 * 9, null), 1024), 4]].map(([file, frames]) => ({
  file: u8("wtfile", file), frames, out: u8("wtout", L.wavetableOf(file, frames)),
}));

// names
M.names = ["Kick_C2", "  Weird!! Name  F#3.wav", "bass Bb1", "", "ABCDEFGHIJKLMNOP", "noteA-1x", "xC4", "C10", "Pad_G#5_long"]
  .map((s) => ({ input: s, clean: L.cleanName(s), note: L.noteFromName(s) }));

// slice points
M.cuts = [[4, 10000], [32, 1000], [32, 3000], [8, 100]].map(([count, n]) => ({ count, n, even: L.evenCuts(count, n) }));

// a bank of int16 samples -> the image, byte for byte (over the windows' seams, with loops, slices, a wavetable and a
// factory entry)
const sample = (n, k, extra = {}) => ({ name: `Test_${k}!`, s: tone(n, k), root: 40 + k, loop: k % 3 ? [k * 10, Math.max(1, n - k)] : null,
  bars: k % 5, rate: [11025, 16000, 22050, 32000][k % 4], ...extra });
const itemJSON = (smp) => smp.flags & L.E_WT
  ? { name: smp.name, wavetable: u8("bkwt", smp.adpcm), flags: smp.flags }
  : { name: smp.name, pcm: i16("bkpcm", smp.s), root: smp.root, loop: smp.loop, bars: smp.bars, rate: smp.rate, flags: smp.flags || 0, cuts: smp.cuts || null };
const bankCase = (items) => ({ items: items.map(itemJSON), image: u8("bkimg", L.userBank(items)) });
M.bank = [];
{
  const lens = [30000, 5, 64, 65, 120000, 47000, 90000, 333, 22050];   // ~165 KB: over the windows' seam
  M.bank.push(bankCase(lens.map((n, k) => sample(n, k))));
  const wt = new Uint8Array(2048).map((_, i) => (Math.round(100 * Math.sin(i / 128 * 2 * Math.PI * (1 + (i >> 7)))) & 255));
  M.bank.push(bankCase([
    sample(8000, 1, { cuts: L.evenCuts(8, 8000) }),
    { name: "my wave", adpcm: wt, flags: L.E_WT },
    sample(4000, 2, { flags: L.E_FACTORY, name: "909 kick" }),
    sample(12345, 4, { cuts: [0, 3000, 30000, 50000] }),
  ]));
  // the update record's mark: a wavetable whose bytes hold "AT" where a sector of window 1 has its mark, so the
  // layout pads it away. Find a first sample's length that puts the wavetable over a mark.
  for (let n = 190000; n < 230000; n += 500) {
    const first = sample(n, 3, { loop: null });
    const plain = { name: "marked", adpcm: new Uint8Array(2048), flags: L.E_WT };
    const img = L.userBank([first, plain]);
    const h = L.parseHeader(img.subarray(0, L.BANK_HDR));
    const at = h.entries[1].adpOff;
    const mark = [...Array(0x17000 / 0x1000).keys()].map((s) => 0x1B000 + s * 0x1000 + 0xF06).find((v) => v >= at && v + 2 <= at + 2048);
    if (mark === undefined) continue;
    const wt = new Uint8Array(2048);
    wt[mark - at] = 0x41; wt[mark - at + 1] = 0x54;
    const items = [first, { name: "marked", adpcm: wt, flags: L.E_WT }];
    const c = bankCase(items);
    c.padded = L.parseHeader(L.userBank(items).subarray(0, L.BANK_HDR)).entries[1].adpOff !== at;
    M.bank.push(c);
    break;
  }
}
// what can't be built
M.bankErrors = [
  { what: "too long", items: [sample(400000, 0, { rate: 32000 })].map(itemJSON) },
  { what: "bad cuts", items: [sample(1000, 1, { cuts: [0, 10] })].map(itemJSON) },
];

// the upload's frames: every SysEx message, concatenated
M.frames = M.bank.slice(0, 2).map((c, k) => {
  const img = L.userBank(k === 0 ? [sample(3000, 1)] : [sample(70000, 2), sample(300, 5)]);
  const msgs = [...L.frames(img)].map(([cmd, args, ms, what]) => ({ cmd, ms, what: String(what), bytes: [0xF0, ...L.HDR, cmd, ...args, 0xF7] }));
  return { image: u8("frimg", img), count: msgs.length, sysex: u8("frsysex", msgs.flatMap((m) => m.bytes)),
    timeouts: msgs.map((m) => m.ms) };
});

// a bank read back -> its samples kept as stored -> the same image
M.kept = M.bank.map((c) => ({ image: c.image }));

// build: new samples at the highest rate that fits (float path: compare within a rounding)
M.build = [[[floats(44100 * 3, 1), 44100], [floats(48000, 2), 48000]], [[floats(22050 * 11, 3), 22050], [floats(22050 * 7, 4), 22050]]]
  .map((srcs, k) => {
    const items = srcs.map(([x, sr], i) => ({ name: `src ${k}${i}`, x, sr, loop: i ? [100, 9000] : null, root: 50 + i, bars: 0, rate: null }));
    const { img, chose } = L.build(items);
    return { sources: items.map((it) => ({ name: it.name, x: f32("bdx", it.x), from: it.sr, loop: it.loop, root: it.root })),
      rate: chose, image: u8("bdimg", img) };
  });

// makeRoom: a full bank of user samples at 32 kHz and a factory set that no longer fits beside them
{
  const factory = [0, 1, 2].map((k) => sample(20000, k, { name: `factory ${k}`, flags: L.E_FACTORY, rate: 22050, loop: null }));
  const users = [0, 1, 2, 3, 4, 5].map((k) => sample(60000, k + 5, { name: `user ${k}`, rate: 32000, loop: [10, 50000] }));
  const kept = L.keptOf(L.userBank(users));
  const factoryKept = L.keptOf(L.userBank(factory));
  const room = L.makeRoom(kept, factoryKept);
  M.makeRoom = { users: u8("mruser", L.userBank(users)), factory: u8("mrfac", L.userBank(factory)),
    cap: room ? room.cap : -1, changed: room ? room.changed : [], need: room ? room.need : 0,
    image: room ? u8("mrimg", L.userBank(room.items)) : null };
}

// a .loom8 backup: an fm1-base part (two records), its CRC, then sections, LSMP among them
{
  const img = L.userBank([sample(5000, 1), sample(900, 2)]);
  const rec = (n) => { const b = Buffer.alloc(8 + n); b.writeUInt16LE(n, 2); return b; };
  const head = Buffer.alloc(16); head.write("LM8B", 0); head.writeUInt16LE(2, 6);
  const section = (tag, data) => { const b = Buffer.alloc(12 + data.length); b.write(tag, 0); b.writeUInt32LE(data.length, 4);
    Buffer.from(data).copy(b, 8); b.writeUInt32LE(L.crc32(data), 8 + data.length); return b; };
  const file = Buffer.concat([head, rec(10), rec(3), Buffer.alloc(4), section("XTRA", new Uint8Array([1, 2, 3])), section("LSMP", img)]);
  M.backup = { file: u8("bkfile", new Uint8Array(file)), image: u8("bklsmp", L.backupBank(new Uint8Array(file))) };
}

writeFileSync(join(OUT, "manifest.json"), JSON.stringify(M, null, 1));
console.log(`${nfile} files in ${OUT} (upstream ${commit.slice(0, 7)})`);

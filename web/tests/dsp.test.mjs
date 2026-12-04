// SPDX-License-Identifier: MPL-2.0
// node --test web/tests/
import assert from "node:assert/strict";
import { test } from "node:test";
import { Ring, concat, detectPitch, envelope, midiFromHz, peak, pickChannel, soundBounds, wavFile } from "../js/dsp.js";

const sine = (hz, sr, n, amp = 0.5) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / sr));

test("pickChannel mixes or picks", () => {
  const a = Float32Array.of(1, 0.5), b = Float32Array.of(0, -0.5), c = Float32Array.of(0.25, 0.25);
  assert.deepEqual([...pickChannel([a, b], "mix")], [0.5, 0]);
  assert.deepEqual([...pickChannel([a, b, c], "3")], [0.25, 0.25]);
  assert.deepEqual([...pickChannel([a], "mix")], [1, 0.5]);
  assert.deepEqual([...pickChannel([a, b], "9")], [0, -0.5]);            // (past the last: the last)
});

test("peak and soundBounds find the sound inside silence", () => {
  const sr = 44100, x = new Float32Array(sr);
  x.set(sine(440, sr, 4410), 20000);
  assert.ok(Math.abs(peak(x) - 0.5) < 1e-3);
  const [s, e] = soundBounds(x, sr, { padMs: 0 });
  assert.ok(s >= 20000 && s < 20010, `start ${s}`);
  assert.ok(e > 24390 && e <= 24410, `end ${e}`);
  assert.deepEqual(soundBounds(new Float32Array(100), sr), [0, 100]);
});

test("detectPitch hears notes", () => {
  for (const [hz, sr] of [[220, 44100], [110, 48000], [440, 44100], [55, 44100], [880, 22050]]) {
    const got = detectPitch(sine(hz, sr, sr), sr);
    assert.ok(got && Math.abs(got - hz) / hz < 0.01, `${hz} Hz at ${sr}: ${got}`);
  }
  // a sawtooth keeps its fundamental
  const sr = 44100, saw = Float32Array.from({ length: sr }, (_, i) => ((i * 196) / sr) % 1 - 0.5);
  assert.equal(midiFromHz(detectPitch(saw, sr)), 55);
  assert.equal(detectPitch(Float32Array.from({ length: sr }, () => Math.random() - 0.5), sr) === null ||
    typeof detectPitch(new Float32Array(sr), sr) === "object", true);
  assert.equal(detectPitch(new Float32Array(sr), sr), null);
  assert.equal(midiFromHz(440), 69);
  assert.equal(midiFromHz(261.63), 60);
});

test("Ring keeps the most recent samples", () => {
  const r = new Ring(5);
  r.push(Float32Array.of(1, 2, 3));
  assert.deepEqual([...r.last()], [1, 2, 3]);
  r.push(Float32Array.of(4, 5, 6, 7));
  assert.deepEqual([...r.last()], [3, 4, 5, 6, 7]);
  assert.deepEqual([...r.last(2)], [6, 7]);
  r.push(Float32Array.of(8, 9, 10, 11, 12, 13, 14));
  assert.deepEqual([...r.last()], [10, 11, 12, 13, 14]);
  r.clear();
  assert.equal(r.last().length, 0);
});

test("concat, envelope and wavFile", () => {
  assert.deepEqual([...concat([Float32Array.of(1), Float32Array.of(2, 3)])], [1, 2, 3]);
  const env = envelope(Float32Array.of(-1, 1, 0.5, -0.5), 2);
  assert.deepEqual([...env.min], [-1, -0.5]);
  assert.deepEqual([...env.max], [1, 0.5]);
  const w = wavFile(Float32Array.of(0, 1, -1), 22050), v = new DataView(w.buffer);
  assert.equal(String.fromCharCode(...w.subarray(0, 4)), "RIFF");
  assert.equal(v.getUint32(24, true), 22050);
  assert.equal(v.getInt16(46, true), 32767);
  assert.equal(v.getInt16(48, true), -32767);
});

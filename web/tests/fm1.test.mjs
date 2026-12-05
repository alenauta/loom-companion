// SPDX-License-Identifier: MPL-2.0
// The app's FM-1 code against a simulated FM-1 (fake-fm1.mjs), with upstream's own bank and protocol code.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Bank, L, cutsOfTake, itemOfTake } from "../js/fm1.js";
import { makeAccess } from "./fake-fm1.mjs";

const tone = (n, k, amp = 20000) => Int16Array.from({ length: n }, (_, i) => Math.round(amp * Math.sin(i * (0.01 + k * 0.003))));
const smp = (name, n, k, extra = {}) => ({ name, s: tone(n, k), root: 60, loop: null, bars: 0, rate: 22050, ...extra });
const take = (name, seconds, sr = 48000, extra = {}) => {
  const samples = Float32Array.from({ length: Math.round(seconds * sr) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 220 * i) / sr));
  return { id: 1, name, samples, sr, start: 0, end: samples.length, root: 57, loop: false, bars: 0, ...extra };
};

/**
 * A Bank wired to a simulated FM-1.
 * @param {?Uint8Array} image The FM-1's bank.
 * @return {{bank: Bank, fm1: Object}} Both.
 */
function setup(image = null) {
  const { access, fm1 } = makeAccess(image);
  const factoryImg = L.userBank([smp("909 kick", 3000, 1, { flags: L.E_FACTORY }), smp("piano", 5000, 2, { flags: L.E_FACTORY })]);
  const bank = new Bank({ midi: async () => access, fetchFactory: async () => factoryImg });
  return { bank, fm1 };
}

test("itemOfTake keeps the selection, the loop and the name LOOM-8 can show", () => {
  const t = take("My Kick Drum!!", 1, 44100, { start: 100, end: 1100, loop: true, bars: 2 });
  const it = itemOfTake(t);
  assert.equal(it.x.length, 1000);
  assert.deepEqual(it.loop, [0, 999]);
  assert.equal(it.name, "my kick dru");
  assert.equal(it.bars, 2);
  assert.equal(it.rate, null);
});

test("connects past a loopback and never uses the Bluetooth port; an empty bank reads as empty", async () => {
  const { bank } = setup();
  await bank.connect();
  assert.ok(bank.link);
  await bank.read();
  assert.equal(bank.readOk, true);
  assert.deepEqual(bank.items, []);
  assert.deepEqual(bank.fset, []);
});

test("reads samples and LOOM-8's sounds apart, adds a take, sends, and reads back", async () => {
  const img = L.userBank([smp("old one", 8000, 3), smp("909 kick", 3000, 1, { flags: L.E_FACTORY })]);
  const { bank, fm1 } = setup(img);
  await bank.read();
  assert.deepEqual(bank.items.map((it) => it.name), ["old one"]);
  assert.deepEqual(bank.fset.map((it) => it.name), ["909 kick"]);
  assert.equal(bank.dirty, false);
  bank.add(take("new take", 0.5));
  assert.equal(bank.dirty, true);
  const p = bank.plan(null);
  assert.equal(p.chose, 22050);
  let saved = null, parts = 0;
  await bank.send(null, { onPart: () => parts++, backup: async (b, meta) => { saved = { b, meta }; } });
  assert.ok(parts > 0);
  assert.deepEqual(saved.meta, { samples: 1, factory: true });
  assert.equal(L.parseHeader(saved.b.subarray(0, L.BANK_HDR)).count, 2);
  assert.deepEqual(bank.items.map((it) => it.name), ["old one", "new take"]);
  assert.equal(bank.items[1].isNew, undefined);                        // (now as read back)
  assert.equal(bank.items[1].rate, 22050);
  assert.deepEqual(bank.fset.map((it) => it.name), ["909 kick"]);
  assert.equal(fm1.count(), 3);
  assert.equal(bank.dirty, false);
});

test("restores a backup", async () => {
  const before = L.userBank([smp("keep me", 4000, 4)]);
  const { bank, fm1 } = setup(before);
  await bank.read();
  bank.remove(0);
  bank.add(take("replacement", 0.2));
  let saved = null;
  await bank.send(16000, { backup: async (b) => { saved = b; } });
  assert.deepEqual(bank.items.map((it) => it.name), ["replacement"]);
  assert.equal(bank.items[0].rate, 16000);
  await bank.restore(saved);
  assert.deepEqual(bank.items.map((it) => it.name), ["keep me"]);
  assert.equal(fm1.count(), 1);
});

test("removing everything erases the bank; LOOM-8's sounds can be put back", async () => {
  const { bank, fm1 } = setup(L.userBank([smp("a", 2000, 1), smp("909 kick", 3000, 1, { flags: L.E_FACTORY })]));
  await bank.read();
  bank.remove(0);
  bank.leaveOutFactory();
  assert.equal(bank.dirty, true);
  assert.equal(bank.plan().img, null);
  await bank.send(null);
  assert.ok(fm1.log.includes(14), "ERASE sent");
  assert.equal(fm1.count(), 0);
  assert.equal(bank.readOk, true);
  const r = await bank.addFactory();
  assert.equal(r.cap, 0);
  assert.deepEqual(bank.fset.map((it) => it.name), ["909 kick", "piano"]);
  await bank.send(null);
  assert.equal(fm1.count(), 2);
});

test("says what doesn't fit, and keeps to 32 user slots", async () => {
  const { bank } = setup();
  await bank.read();
  bank.add(take("way too long", 30, 44100));
  const p = bank.plan(32000);
  assert.ok(p.err && /too long/.test(p.err), p.err);
  await assert.rejects(bank.send(32000), /too long/);
  bank.remove(0);
  for (let i = 0; i < L.BANK_N; i++) bank.add(take(`s${i}`, 0.01));
  assert.throws(() => bank.add(take("one more", 0.01)), /holds 32 samples/);
});

test("a chopped take goes over as one sample with its slices, played from F3, and reads back with them", async () => {
  const { bank } = setup();
  await bank.read();
  const t = take("my break", 2, 44100, { start: 4410, end: 4410 + 88200 });
  t.cuts = [4410, 4410 + 22050, 4410 + 44100, 4410 + 66150, 100, 999999];   // (two outside the selection: dropped)
  const it = bank.add(t);
  assert.deepEqual(it.cuts, [0, 16384, 32768, 49152]);
  assert.equal(it.root, L.LOOP_ROOT);
  await bank.send(16000);
  const back = bank.items[0];
  assert.equal(back.name, "my break");
  assert.deepEqual(back.cuts, [0, 16384, 32768, 49152]);
  assert.equal(back.root, L.LOOP_ROOT);
});

test("cutsOfTake keeps the slice points LOOM-8 can store", () => {
  assert.equal(cutsOfTake(null, 0, 100), null);
  assert.equal(cutsOfTake([0], 0, 100), null);                           // (one slice: none)
  assert.deepEqual(cutsOfTake([50, 0, 50], 0, 100), [0, 32768]);         // (sorted, once each)
  assert.deepEqual(cutsOfTake([25], 0, 100), [0, 16384]);                 // (the first at 0)
  assert.equal(cutsOfTake(Array.from({ length: 40 }, (_, i) => i * 10), 0, 400).length, 32);
});

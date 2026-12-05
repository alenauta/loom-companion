// SPDX-License-Identifier: MPL-2.0
// The LOOM-8 Companion's page: record (or grab what just played), trim, and send to the FM-1's sample bank.
import { Recorder, audioInputs, audioMode } from "./recorder.js";
import { detectOnsets, detectPitch, evenSlices, midiFromHz, monoOf, soundBounds, wavFile } from "./dsp.js";
import { WaveView } from "./waveform.js";
import { Bank, L } from "./fm1.js";
import * as db from "./idb.js";

const BUILD = "__BUILD__";
const KEEP_SECONDS = 30, MAX_BACKUPS = 10;
const $ = (id) => document.getElementById(id);
const KB = (b) => `${Math.round(b / 1024)} KB`;

let takes = [], editing = null, busy = false, playCtx = null, playing = null, recTimer = 0, recStart = 0;
const bank = new Bank();
const recorder = new Recorder({ keepSeconds: KEEP_SECONDS, onLevel: (v) => meterLevel(v) });
const wave = new WaveView($("wave"), (s, e) => {
  if (!editing) return;
  editing.start = s;
  editing.end = e;
  rechop();
  editChanged();
}, (cuts) => {
  if (!editing) return;
  editing.cuts = cuts;
  if (editing.chop !== "manual") editing.chop = "manual";
  renderChop();
  editChanged();
});

// ---- messages ----------------------------------------------------------------------

/**
 * Shows a status line (and clears the alert).
 * @param {string} t The text.
 */
function say(t) { $("alert").textContent = ""; $("status").textContent = t; }

/**
 * Shows an alert (and clears the status line).
 * @param {string} t The text.
 */
function fail(t) { $("status").textContent = ""; $("alert").textContent = t; }

/**
 * Runs a task with the page marked busy, showing its error if it throws.
 * @param {function(): Promise<void>} fn The task.
 * @return {Promise<void>} Done.
 */
async function run(fn) {
  if (busy) return;
  busy = true;
  renderBank();
  try { await fn(); } catch (e) { fail(e.message || String(e)); }
  busy = false;
  $("progress").hidden = true;
  renderBank();
}

/**
 * A click handler that needs two taps (the first arms the button for 4 s): this page's "are you sure", which also
 * works where a browser has no confirm dialog (apps that host the page).
 * @param {HTMLButtonElement} btn The button.
 * @param {function(): void} fn What the second tap does.
 * @return {function(): void} The handler.
 */
function twoTaps(btn, fn) {
  let timer = 0, label = "";
  return () => {
    if (!btn.classList.contains("armed")) {
      label = btn.textContent;
      btn.classList.add("armed");
      btn.textContent = "Tap again to confirm";
      timer = setTimeout(() => { btn.classList.remove("armed"); btn.textContent = label; }, 4000);
      return;
    }
    clearTimeout(timer);
    btn.classList.remove("armed");
    btn.textContent = label;
    fn();
  };
}

// ---- tabs --------------------------------------------------------------------------

/**
 * Shows one of the three panels.
 * @param {string} name "record", "takes" or "fm1".
 */
function showTab(name) {
  for (const t of ["record", "takes", "fm1"]) {
    $(`tab-${t}`).setAttribute("aria-selected", String(t === name));
    $(t).hidden = t !== name;
  }
  if (name === "takes") { renderTakes(); wave.draw(); }
  if (name === "fm1") renderBank();
}
for (const t of ["record", "takes", "fm1"]) $(`tab-${t}`).onclick = () => showTab(t);

// ---- recording ---------------------------------------------------------------------

let levelFrame = 0, levelNow = 0;

/**
 * Updates the level meter (at most once a frame).
 * @param {number} v The block's peak, 0..1.
 */
function meterLevel(v) {
  levelNow = Math.max(levelNow * 0.8, v);
  if (levelFrame) return;
  levelFrame = requestAnimationFrame(() => {
    levelFrame = 0;
    const m = $("meter");
    m.style.width = `${Math.min(100, levelNow * 100)}%`;
    m.classList.toggle("hot", levelNow > 0.98);
  });
}

/**
 * Fills the input list (names show once the microphone is allowed).
 * @return {Promise<void>} Done.
 */
async function listInputs() {
  const sel = $("input"), was = sel.value, wasName = sel.selectedOptions[0]?.textContent || "";
  const ins = await audioInputs();
  sel.textContent = "";
  sel.append(new Option("default input", ""));
  for (const i of ins) if (i.id && i.id !== "default") sel.append(new Option(i.label, i.id));
  // the choice kept: by its id, else by its name (iOS may give a device a new id once it's in use), else what opened
  const opts = [...sel.options];
  const byId = opts.find((o) => o.value === was && was);
  const byName = !byId && was && opts.find((o) => o.value && o.textContent === wasName);
  const opened = recorder.isOpen && opts.find((o) => o.value && (o.value === recorder.settings?.deviceId || o.textContent === recorder.label));
  sel.value = (byId || byName || (was ? opened : null) || { value: "" }).value;
  $("inputHint").textContent = sel.options.length > 1
    ? (recorder.isOpen ? "Pick an input: it switches straight away." : "")
    : "Only the default input shows until the browser may use one: tap input on, then pick the FM-1 here.";
}

/** Fills the channel list for the open input. */
function listChannels() {
  const sel = $("channel"), was = sel.value;
  sel.textContent = "";
  sel.append(new Option(recorder.channels > 1 ? "mix" : "mono", "mix"));
  if (recorder.channels > 1) for (let c = 1; c <= recorder.channels; c++) sel.append(new Option(String(c), String(c)));
  sel.value = [...sel.options].some((o) => o.value === was) ? was : "mix";
  recorder.pick = sel.value;
}

/** Enables what an open input allows. */
function recordControls() {
  const on = recorder.isOpen;
  $("open").textContent = on ? "input off" : "input on";
  $("open").setAttribute("aria-pressed", String(on));
  $("rec").disabled = !on;
  for (const b of document.querySelectorAll(".grab")) b.disabled = !on;
  if (!on) { $("meter").style.width = "0"; $("tape").textContent = "0"; }
}

/**
 * Opens the input picked in the list.
 * @return {Promise<void>} Done.
 */
async function openInput() {
  const sel = $("input"), asked = sel.value, askedName = sel.selectedOptions[0]?.textContent || "";
  lastInputError = null;
  try {
    const r = await recorder.open(asked);
    await listInputs();
    listChannels();
    const gotName = r.label || [...sel.options].find((o) => o.value === r.got)?.textContent || "the default input";
    $("inputNow").textContent = `listening to: ${gotName} · ${recorder.rate} Hz · ${recorder.channels} ch`;
    if (asked && r.got && r.got !== asked) {
      fail(`Asked for "${askedName}" but the browser opened "${gotName}". iOS keeps one input for the whole phone: ` +
        "unplug and plug the FM-1 back in with this page open, then pick it again. If it still opens the mic, try the " +
        "same page in Safari, or record the FM-1 another way and use Import audio file.");
    } else say(`Input on: ${gotName}.`);
  } catch (e) {
    recorder.close();
    lastInputError = e;
    $("inputNow").textContent = "";
    const msg = (e && e.message) || String(e);
    fail(e && e.name === "NotAllowedError"
      ? "The microphone was not allowed. Allow it for this page (or for the app showing it), then try again."
      : /audio ?session|audio capture/i.test(msg)
        ? "This browser app's audio settings don't allow recording (iOS: \"" + msg + "\"). Record in Safari at this same " +
          "address instead, tap Save WAV, then use Import audio file here to send it."
        : e && e.name === "OverconstrainedError"
          ? `"${askedName}" isn't available any more. Plug it back in, or pick another input.`
          : `Couldn't open the input: ${msg}`);
  }
  recordControls();
  renderDiag().catch(() => {});
}

let lastInputError = null;

/**
 * Fills the diagnostics panel: the browser, its audio mode, the inputs it lists, and what the last open got (for a
 * screenshot when an input misbehaves).
 * @return {Promise<void>} Done.
 */
async function renderDiag() {
  const short = (s) => (s ? `${String(s).slice(0, 8)}…` : "-");
  const lines = [`browser: ${navigator.userAgent}`, `audio mode: ${navigator.audioSession ? navigator.audioSession.type : "(not offered)"}`];
  try {
    const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
    lines.push(`inputs (${all.length}):`);
    for (const d of all) lines.push(`  "${d.label || "(no name yet)"}" id ${short(d.deviceId)} group ${short(d.groupId)}`);
  } catch (e) { lines.push(`inputs: ${e.name}: ${e.message}`); }
  const sel = $("input");
  lines.push(`picked: "${sel.selectedOptions[0]?.textContent || ""}" id ${short(sel.value)}`);
  if (recorder.attempts) for (const a of recorder.attempts) lines.push(`try: ${a}`);
  if (recorder.isOpen) {
    const s = recorder.settings || {};
    lines.push(`opened: "${recorder.label}" id ${short(s.deviceId)} · track ${s.sampleRate || "?"} Hz ${s.channelCount || "?"} ch · engine ${recorder.rate} Hz · ${recorder.channels} ch`);
  }
  if (lastInputError) lines.push(`last error: ${lastInputError.name}: ${lastInputError.message}`);
  $("diagText").textContent = lines.join("\n");
}
$("diag").addEventListener("toggle", () => { if ($("diag").open) renderDiag().catch(() => {}); });
$("diagCopy").onclick = async () => {
  try { await navigator.clipboard.writeText($("diagText").textContent); say("Diagnostics copied."); } catch (_) {
    const r = document.createRange();
    r.selectNodeContents($("diagText"));
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    say("Selected: copy it from the menu.");
  }
};

$("open").onclick = () => {
  if (recorder.isOpen) { stopTake(false); recorder.close(); recordControls(); $("inputNow").textContent = ""; say("Input off."); }
  else openInput();
};
$("input").onchange = () => { if (recorder.isOpen) openInput(); };
if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
  navigator.mediaDevices.addEventListener("devicechange", () => listInputs().catch(() => {}));
}
$("channel").onchange = () => { recorder.pick = $("channel").value; recorder.ring?.clear(); };
setInterval(() => { if (recorder.isOpen) $("tape").textContent = recorder.tapeSeconds.toFixed(0); }, 1000);
$("tapeMax").textContent = String(KEEP_SECONDS);

/**
 * Ends the take being recorded.
 * @param {boolean} keep Whether to keep it as a take.
 */
function stopTake(keep) {
  if (!recorder.isRecording) return;
  clearInterval(recTimer);
  $("rec").classList.remove("on");
  $("rec").setAttribute("aria-label", "Record");
  const x = recorder.stop();
  if (keep) newTake(x, "take", recorder.rate);
}

$("rec").onclick = () => {
  if (recorder.isRecording) { stopTake(true); return; }
  recorder.start();
  recStart = performance.now();
  $("rec").classList.add("on");
  $("rec").setAttribute("aria-label", "Stop");
  recTimer = setInterval(() => { $("recTime").textContent = ((performance.now() - recStart) / 1000).toFixed(1).padStart(4, "0"); }, 100);
};
for (const b of document.querySelectorAll(".grab")) b.onclick = () => newTake(recorder.grab(Number(b.dataset.s)), "grab", recorder.rate);

/**
 * Reads an audio file as mono samples: WAV directly (its own rate and loop, as LOOM-8's tools read it), anything else
 * through the browser's decoder.
 * @param {File} file The file.
 * @return {Promise<{x: Float32Array, sr: number, loop: ?Array<number>}>} Its samples, rate and loop.
 */
async function readAudioFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.wav$/i.test(file.name) || String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF") {
    try {
      const w = L.readWav(bytes);
      return { x: Float32Array.from(w.x), sr: w.rate, loop: w.loop };
    } catch (_) { /* (a WAV upstream can't read: the browser may) */ }
  }
  const Ctx = window.AudioContext || window.webkitAudioContext;
  playCtx = playCtx || new Ctx();
  const buf = await new Promise((resolve, reject) => {
    const p = playCtx.decodeAudioData(bytes.buffer.slice(0), resolve, reject);
    if (p && p.then) p.then(resolve, reject);
  });
  const chs = [];
  for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
  return { x: monoOf(chs), sr: buf.sampleRate, loop: null };
}

$("import").onclick = () => $("importFile").click();
$("importFile").onchange = async (ev) => {
  const files = [...ev.target.files];
  ev.target.value = "";
  for (const f of files) {
    try {
      const { x, sr, loop } = await readAudioFile(f);
      await newTake(x, f.name.replace(/\.[^.]+$/, ""), sr, { exactName: true, loop });
    } catch (e) {
      fail(`Couldn't read ${f.name}: ${e && e.message ? e.message : "not an audio file this browser can open"}.`);
    }
  }
};

// ---- takes -------------------------------------------------------------------------

/**
 * The root note a take's name gives ("pad C3", "bass F#1"), as LOOM-8's own tools read it.
 * @param {Object} t The take.
 * @return {?number} MIDI note, or null when the name has none.
 */
function nameRoot(t) {
  const none = -1, r = L.noteFromName(t.name, none);
  return r === none ? null : r;
}

/**
 * The root note heard in a take's selection.
 * @param {Object} t The take.
 * @return {?number} MIDI note, or null when it has no clear pitch.
 */
function heardRoot(t) {
  const hz = detectPitch(t.samples.subarray(t.start, t.end), t.sr);
  return hz ? midiFromHz(hz) : null;
}

/**
 * Keeps new audio as a take (trimmed to where the sound is, its root note guessed) and opens it.
 * @param {Float32Array} x The samples.
 * @param {string} kind "take" or "grab" (numbered), or the take's name with `exactName`.
 * @param {number} sr Their sample rate.
 * @param {{exactName?: boolean, loop?: ?Array<number>}=} opts A name as given, and a loop from a file.
 * @return {Promise<void>} Done.
 */
async function newTake(x, kind, sr, { exactName = false, loop = null } = {}) {
  if (x.length < sr * 0.05) { fail("That's too short to keep."); return; }
  const n = takes.length + 1;
  const [start, end] = loop ? [0, x.length] : soundBounds(x, sr);
  const t = { name: exactName ? kind : `${kind} ${n}`, created: Date.now(), sr, samples: x, start, end, root: 60,
    loop: !!loop, bars: 0 };
  t.root = nameRoot(t) ?? heardRoot(t) ?? 60;
  t.id = await db.put("takes", t);
  takes.push(t);
  openEditor(t);
  showTab("takes");
  say(`Kept ${((end - start) / t.sr).toFixed(2)} s as "${t.name}". Trim it, then add it to the FM-1 list.`);
}

/** Lists the takes. */
function renderTakes() {
  $("ntakes").textContent = takes.length ? `(${takes.length})` : "";
  const list = $("takeList");
  list.textContent = "";
  if (!takes.length) {
    list.innerHTML = '<div class="empty">No takes yet. Record one, or grab what just played.</div>';
    return;
  }
  for (const t of [...takes].reverse()) {
    const row = document.createElement("div"), secs = ((t.end - t.start) / t.sr).toFixed(2);
    row.className = "take";
    const info = document.createElement("div");
    info.className = "info";
    info.innerHTML = '<div class="nm"></div><small></small>';
    info.querySelector(".nm").textContent = t.name;
    info.querySelector("small").textContent = `${secs} s · ${L.noteName(t.root)}${t.loop ? " · loop" : ""}${t.cuts && t.cuts.length > 1 ? ` · ${t.cuts.length} slices` : ""} · ${new Date(t.created).toLocaleString()}`;
    const play = document.createElement("button");
    play.textContent = "▶";
    play.setAttribute("aria-label", `Play ${t.name}`);
    play.onclick = () => playTake(t);
    const edit = document.createElement("button");
    edit.textContent = "edit";
    edit.onclick = () => { openEditor(t); window.scrollTo({ top: 0, behavior: "smooth" }); };
    row.append(info, play, edit);
    list.append(row);
  }
}

/**
 * Opens a take in the editor.
 * @param {Object} t The take.
 */
function openEditor(t) {
  stopPlaying();
  editing = t;
  $("editor").hidden = false;
  $("name").value = t.name;
  $("root").value = String(t.root);
  $("loop").checked = !!t.loop;
  $("bars").value = String(t.bars || 0);
  wave.sliceMode = false;
  wave.set(t.samples, t.start, t.end, t.cuts || null);
  editFacts();
  renderChop();
}

/** Shows the selection's length and root. */
function editFacts() {
  const t = editing;
  if (t) {
    const sl = t.cuts && t.cuts.length > 1 ? ` · ${t.cuts.length} slices` : "";
    $("facts").textContent = `${((t.end - t.start) / t.sr).toFixed(2)} s / ${(t.samples.length / t.sr).toFixed(2)} s · ${t.sr} Hz${sl}`;
  }
}

let saveTimer = 0;

/** Saves the take being edited (shortly after the last change). */
function editChanged() {
  editFacts();
  clearTimeout(saveTimer);
  const t = editing;
  saveTimer = setTimeout(() => db.put("takes", t).catch((e) => fail(`Couldn't save the take: ${e.message}`)), 400);
}

for (let n = 0; n < 128; n++) $("root").append(new Option(L.noteName(n), String(n)));
$("bars").append(new Option("one-shot", "0"));
for (let b = 1; b <= L.BARS_MAX; b++) $("bars").append(new Option(`${b} bar${b > 1 ? "s" : ""}`, String(b)));
$("name").oninput = () => { editing.name = $("name").value || "sample"; editChanged(); };
$("root").onchange = () => { editing.root = Number($("root").value); editChanged(); };
$("loop").onchange = () => { editing.loop = $("loop").checked; editChanged(); };
$("bars").onchange = () => { editing.bars = Number($("bars").value); editChanged(); };
$("closeEdit").onclick = () => { stopPlaying(); editing = null; $("editor").hidden = true; renderTakes(); };
$("trim").onclick = () => {
  const t = editing, [s, e] = soundBounds(t.samples, t.sr);
  const cutStart = s - t.start, cutEnd = t.end - e;
  if (s === t.start && e === t.end) { say("Nothing to trim: no silence found at the ends."); return; }
  t.start = s; t.end = e;
  wave.set(t.samples, s, e);
  rechop();
  editChanged();
  say(`Trimmed: ${(Math.abs(cutStart) / t.sr).toFixed(2)} s ${cutStart >= 0 ? "off" : "back on"} the start, ` +
    `${(Math.abs(cutEnd) / t.sr).toFixed(2)} s ${cutEnd >= 0 ? "off" : "back on"} the end.`);
};
$("whole").onclick = () => {
  editing.start = 0; editing.end = editing.samples.length;
  wave.set(editing.samples, 0, editing.end);
  rechop();
  editChanged();
};
$("detect").onclick = () => {
  const r = heardRoot(editing);
  if (r === null) { fail("No clear pitch in this sound: pick the root note yourself."); return; }
  editing.root = r;
  $("root").value = String(r);
  editChanged();
  say(`Heard ${L.noteName(r)}.`);
};
$("play").onclick = () => (playing ? stopPlaying() : playTake(editing));
$("export").onclick = () => {
  const t = editing, bytes = wavFile(t.samples.subarray(t.start, t.end), t.sr);
  saveFile(new Blob([bytes], { type: "audio/wav" }), `${L.cleanName(t.name)}.wav`);
};
$("deleteTake").onclick = twoTaps($("deleteTake"), async () => {
  const t = editing;
  stopPlaying();
  await db.del("takes", t.id);
  takes = takes.filter((x) => x !== t);
  editing = null;
  $("editor").hidden = true;
  renderTakes();
  say(`Deleted "${t.name}".`);
});
$("toBank").onclick = () => {
  if (!bank.readOk) { showTab("fm1"); fail("Connect and read the FM-1 first, then add the take."); return; }
  try {
    const it = bank.add(editing);
    showTab("fm1");
    say(`"${it.name}" is in the list as user ${bank.count}${it.cuts ? ` with ${it.cuts.length} slices (play it with the slice engine)` : ""}. Press send to put it on the FM-1.`);
  } catch (e) { fail(e.message); }
};

// ---- chop ---------------------------------------------------------------------------

/** Works out the take's slice points from its chop mode (auto: its hits; 4..32: even; manual: kept, inside the selection). */
function rechop() {
  const t = editing;
  if (!t) return;
  const mode = t.chop || "off";
  if (mode === "off") t.cuts = null;
  else if (mode === "manual") {
    const inside = (t.cuts || []).filter((c) => c > t.start && c < t.end);
    t.cuts = inside.length ? [t.start, ...inside] : null;
  } else if (mode === "auto") {
    t.cuts = detectOnsets(t.samples, t.sr, { from: t.start, to: t.end, sensitivity: (t.sens ?? 50) / 100 });
  } else t.cuts = evenSlices(t.start, t.end, Number(mode));
  if (t.cuts && t.cuts.length < 2) t.cuts = null;
  wave.setCuts(t.cuts);
  renderChop();
}

/** Shows the chop controls for the take being edited. */
function renderChop() {
  const t = editing;
  if (!t) return;
  const mode = t.chop || "off", sliced = !!(t.cuts && t.cuts.length > 1);
  for (const b of $("chopMode").querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.v === mode));
  $("sensRow").hidden = mode !== "auto";
  $("sens").value = String(t.sens ?? 50);
  $("sensVal").textContent = String(t.sens ?? 50).padStart(2, "0");
  $("sliceKeys").hidden = mode === "off" && !sliced;
  $("chopHint").hidden = !sliced && !wave.sliceMode;
  $("editSlices").setAttribute("aria-pressed", String(wave.sliceMode));
  $("editHint").hidden = !wave.sliceMode;
  $("split").disabled = !sliced;
  const chips = $("chips");
  chips.textContent = "";
  if (sliced) {
    t.cuts.forEach((c, i) => {
      const b = document.createElement("button"), end = i + 1 < t.cuts.length ? t.cuts[i + 1] : t.end;
      b.textContent = String(i + 1).padStart(2, "0");
      b.setAttribute("aria-label", `Play slice ${i + 1}`);
      b.onclick = () => playRange(t, c, end);
      chips.append(b);
    });
  }
  editFacts();
}

for (const b of $("chopMode").querySelectorAll("button")) {
  b.onclick = () => {
    const t = editing;
    t.chop = b.dataset.v;
    if (t.chop === "off") wave.sliceMode = false;
    rechop();
    editChanged();
    say(t.cuts ? `${t.cuts.length} slices.` : t.chop === "auto" ? "No hits found: raise the sensitivity." : "Chop off.");
  };
}
$("sens").oninput = () => { editing.sens = Number($("sens").value); rechop(); editChanged(); };
$("editSlices").onclick = () => {
  wave.sliceMode = !wave.sliceMode;
  if (wave.sliceMode && (editing.chop || "off") === "off") editing.chop = "manual";
  renderChop();
};
$("split").onclick = async () => {
  const t = editing;
  if (!t.cuts) return;
  const made = [];
  for (let i = 0; i < t.cuts.length; i++) {
    const from = t.cuts[i], to = i + 1 < t.cuts.length ? t.cuts[i + 1] : t.end, x = t.samples.slice(from, to);
    const nt = { name: `${L.cleanName(t.name).slice(0, 8)} ${String(i + 1).padStart(2, "0")}`, created: Date.now(), sr: t.sr,
      samples: x, start: 0, end: x.length, root: t.root, loop: false, bars: 0 };
    nt.id = await db.put("takes", nt);
    made.push(nt);
  }
  takes.push(...made);
  renderTakes();
  say(`Split into ${made.length} takes (${made[0].name} to ${made[made.length - 1].name}). Add the ones you want to the FM-1 list.`);
};

// ---- playback ------------------------------------------------------------------------

/**
 * Plays part of a take through the loudspeaker. On iPhone, recording puts the audio in a call-like mode that plays
 * through the earpiece, so an open input pauses while it plays and opens again after.
 * @param {Object} t The take.
 * @param {number} from First sample.
 * @param {number} to One past the last.
 * @return {Promise<void>} Started.
 */
async function playRange(t, from, to) {
  stopPlaying();
  if (recorder.isRecording) { fail("Stop recording first."); return; }
  const reopen = recorder.isOpen;
  if (reopen) { recorder.close(); recordControls(); }
  audioMode("playback");
  const Ctx = window.AudioContext || window.webkitAudioContext;
  playCtx = playCtx || new Ctx();
  await playCtx.resume();
  const x = t.samples.subarray(from, to), buf = playCtx.createBuffer(1, Math.max(1, x.length), t.sr);
  buf.getChannelData(0).set(x);
  const src = playCtx.createBufferSource();
  src.buffer = buf;
  src.connect(playCtx.destination);
  const t0 = playCtx.currentTime;
  src.start();
  playing = { src, t, raf: 0, reopen };
  $("play").textContent = "■ stop";
  const tick = () => {
    if (!playing || playing.src !== src) return;
    const at = from + Math.round((playCtx.currentTime - t0) * t.sr);
    if (editing === t) wave.setHead(Math.min(at, to));
    playing.raf = requestAnimationFrame(tick);
  };
  tick();
  src.onended = () => { if (playing && playing.src === src) stopPlaying(); };
}

/**
 * Plays a take's selection.
 * @param {Object} t The take.
 * @return {Promise<void>} Started.
 */
function playTake(t) { return playRange(t, t.start, t.end); }

/** Stops playback (and opens the input again if playing paused it). */
function stopPlaying() {
  if (!playing) return;
  const reopen = playing.reopen;
  cancelAnimationFrame(playing.raf);
  try { playing.src.stop(); } catch (_) { /* already ended */ }
  playing = null;
  $("play").textContent = "▶ play";
  wave.setHead(-1);
  audioMode("auto");
  if (reopen) openInput();
}

/**
 * Hands a file to the user: the share sheet where there is one (phones), else a download.
 * @param {Blob} blob The file's contents.
 * @param {string} name Its name.
 * @return {Promise<void>} Done.
 */
async function saveFile(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ---- the FM-1 ----------------------------------------------------------------------

/** @return {?number} The quality picked for new samples (null: the best that fits). */
function rateChoice() { const v = $("rate").value; return v === "auto" ? null : Number(v); }

let planTimer = 0;

/** Shows the bank as it will be sent (worked out just after the page updates: it takes a moment for long takes). */
function renderBank() {
  const ok = bank.readOk || bank.unsure;
  $("link").textContent = bank.link ? "fm-1 · on" : "fm-1 · off";
  $("link").classList.toggle("on", !!bank.link);
  $("connect").disabled = busy;
  $("connect").textContent = bank.readOk ? "read the fm-1 again" : "connect and read the fm-1";
  $("bankCard").hidden = !ok;
  if (!ok) return;
  $("send").disabled = true;
  $("usageText").textContent = "Working out the bank…";
  clearTimeout(planTimer);
  planTimer = setTimeout(renderPlan, 30);
}

/** Lists the samples and the room they take, and enables Send when there's something to send. */
function renderPlan() {
  const rate = rateChoice(), plan = bank.plan(rate), list = $("bankList");
  list.textContent = "";
  if (!bank.items.length) list.innerHTML = '<li class="empty">No samples of your own. Add takes from the Takes tab.</li>';
  bank.items.forEach((it, i) => {
    const li = document.createElement("li"), f = Bank.facts(it, plan.chose || rate);
    if (it.isNew) li.className = "new";
    li.innerHTML = '<span class="slot"></span><div class="info"><div class="nm"></div><small></small></div>';
    li.querySelector(".slot").textContent = String(i + 1).padStart(2, "0");
    li.querySelector(".nm").textContent = it.name;
    li.querySelector("small").textContent = `${f.seconds.toFixed(2)} s · ${(f.rate / 1000).toFixed(f.rate % 1000 ? 1 : 0)} kHz · ${L.noteName(it.root)}${it.loop ? " · loop" : ""}${it.cuts ? ` · ${it.cuts.length} slices` : ""}`;
    const rm = document.createElement("button");
    rm.textContent = "✕";
    rm.setAttribute("aria-label", `Remove ${it.name}`);
    rm.disabled = busy;
    rm.onclick = () => { bank.remove(i); renderBank(); say(`${it.name} removed from the list: Send to apply.`); };
    li.append(rm);
    list.append(li);
  });
  const used = plan.err ? 0 : plan.used, frac = used / L.BANK_MAX_DATA;
  $("usage").style.width = `${Math.min(100, frac * 100)}%`;
  $("usage").classList.toggle("hot", !!plan.err || frac > 0.95);
  $("usageText").textContent = plan.err
    ? `Doesn't fit: ${plan.err}. Remove a sample, trim takes shorter, or pick a lower quality.`
    : `${KB(used)} of ${KB(L.BANK_MAX_DATA)} used · ${bank.items.length} of ${L.BANK_N} slots` +
      (plan.chose && bank.items.some((it) => it.isNew) ? ` · new samples at ${(plan.chose / 1000).toFixed(plan.chose % 1000 ? 1 : 0)} kHz` : "");
  const inBank = bank.fset.length > 0;
  $("factoryText").textContent = inBank ? "loom-8's own sounds · in the bank" : "loom-8's own sounds · left out";
  $("factoryBtn").textContent = inBank ? "leave out" : "put back";
  $("factoryBtn").disabled = busy;
  $("send").disabled = busy || !!plan.err || !bank.dirty;
  renderBackups();
}

$("rate").onchange = () => renderBank();
$("connect").onclick = () => run(async () => {
  say("Looking for the FM-1…");
  await bank.connect();
  renderBank();
  await readBank();
});

/**
 * Reads the bank, with a progress bar.
 * @return {Promise<void>} Done.
 */
async function readBank() {
  say("Reading the samples…");
  const bar = $("progress");
  bar.hidden = false;
  bar.value = 0;
  await bank.read((f) => { bar.value = f * 100; });
  bar.hidden = true;
  say(`Read ${bank.count} sample${bank.count === 1 ? "" : "s"} from the FM-1${bank.fset.length ? ", and LOOM-8's own sounds" : ""}.`);
}

$("factoryBtn").onclick = () => run(async () => {
  if (bank.fset.length) {
    bank.leaveOutFactory();
    say("LOOM-8's own sounds left out (the kits' sample drums and the presets that use them go silent). Send to apply.");
    return;
  }
  say("Fetching LOOM-8's sounds…");
  const r = await bank.addFactory();
  say(r.cap ? `LOOM-8's sounds put back; to make room ${r.changed.join(", ")} now at ${r.cap / 1000 | 0} kHz. Send to apply.`
    : "LOOM-8's sounds put back. Send to apply.");
});

$("send").onclick = twoTaps($("send"), () => run(async () => {
  const bar = $("progress");
  bar.hidden = false;
  bar.value = 0;
  say("Sending… keep the cable in.");
  await bank.send(rateChoice(), { onPart: (f) => { bar.value = f * 100; }, backup: saveBackup });
  bar.hidden = true;
  say(`Done: ${bank.count} sample${bank.count === 1 ? "" : "s"} on the FM-1${bank.count ? `, user 1 to user ${bank.count}` : ""}.`);
}));

/**
 * Keeps the bank as it was before a send (the last MAX_BACKUPS of them).
 * @param {Uint8Array} img The bank image as read.
 * @param {{samples: number, factory: boolean}} meta What was in it.
 * @return {Promise<void>} Done.
 */
async function saveBackup(img, meta) {
  await db.put("backups", { when: Date.now(), img, ...meta });
  const all = await db.all("backups");
  for (const old of all.slice(0, Math.max(0, all.length - MAX_BACKUPS))) await db.del("backups", old.id);
}

let backupsShown = "";

/**
 * Lists the backups on this device.
 * @return {Promise<void>} Done.
 */
async function renderBackups() {
  const all = await db.all("backups"), key = all.map((b) => b.id).join() + busy;
  $("backupCard").hidden = !all.length;
  if (key === backupsShown) return;
  backupsShown = key;
  const list = $("backupList");
  list.textContent = "";
  for (const b of [...all].reverse()) {
    const li = document.createElement("li"), when = new Date(b.when).toLocaleString();
    li.innerHTML = '<div class="nm"></div><div class="keys"></div>';
    li.querySelector(".nm").textContent = `${when} · ${b.samples} sample${b.samples === 1 ? "" : "s"}${b.factory ? " + LOOM-8's sounds" : ""}`;
    const dl = document.createElement("button");
    dl.textContent = "save file";
    dl.onclick = () => saveFile(new Blob([b.img], { type: "application/octet-stream" }), `loom8-bank-${new Date(b.when).toISOString().slice(0, 19).replace(/[:T]/g, "-")}.bin`);
    const rs = document.createElement("button");
    rs.textContent = "restore";
    rs.disabled = busy || !bank.link;
    rs.onclick = twoTaps(rs, () => run(async () => {
      const bar = $("progress");
      bar.hidden = false;
      say("Restoring the backup… keep the cable in.");
      await bank.restore(b.img, (f) => { bar.value = f * 100; });
      say(`Restored: ${bank.count} sample${bank.count === 1 ? "" : "s"} on the FM-1.`);
    }));
    li.querySelector(".keys").append(dl, rs);
    list.append(li);
  }
}

// ---- theme -------------------------------------------------------------------------

const THEMES = { auto: "◐", light: "○", dark: "●" };

/**
 * Applies a theme (auto follows the system) and remembers it.
 * @param {string} t "auto", "light" or "dark".
 */
function applyTheme(t) {
  if (t === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  try { localStorage.setItem("theme", t); } catch (_) { /* private mode */ }
  $("theme").textContent = THEMES[t];
  $("theme").setAttribute("aria-label", `Theme: ${t}`);
  $("themeColor").setAttribute("content", getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
  wave.draw();
}
$("theme").onclick = () => {
  const order = Object.keys(THEMES), now = document.documentElement.dataset.theme || "auto";
  applyTheme(order[(order.indexOf(now) + 1) % order.length]);
};
window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => applyTheme(document.documentElement.dataset.theme || "auto"));
applyTheme(document.documentElement.dataset.theme || "auto");

// ---- start -------------------------------------------------------------------------

window.addEventListener("beforeunload", (ev) => {
  if (bank.unsure || recorder.isRecording) { ev.preventDefault(); ev.returnValue = ""; }
});
$("build").textContent = BUILD.includes("BUILD") ? "dev" : BUILD;
if (!navigator.requestMIDIAccess) {
  $("connect").insertAdjacentHTML("afterend", '<p class="hint">This browser has no Web MIDI: you can record and trim here, ' +
    "and send from Chrome (Android, computer) or, on iPhone, the MIDIWeb Browser app.</p>");
}
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
(async () => {
  try { takes = await db.all("takes"); } catch (e) { fail(`Couldn't open this device's storage: ${e.message}`); }
  renderTakes();
  listInputs().catch(() => {});
  renderBackups().catch(() => {});
})();

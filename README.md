# LOOM-8 Companion

A phone companion for [LOOM-8](https://github.com/charlesvestal/fm1-loom), Charles Vestal's custom firmware for the
M-VAVE FM-1: record a sound (the phone's mic, a USB interface, or the FM-1's own USB audio), trim it, and send it to
the FM-1's sample bank over USB, with no computer in between.

**Open it:** https://alenauta.github.io/loom-companion/

Unofficial; not affiliated with M-VAVE or with the LOOM-8 project.

## Where it runs

| Device | Record | Send to the FM-1 |
|---|---|---|
| Android phone, Chrome, USB-C OTG cable | yes | yes |
| Computer, Chrome or Edge | yes | yes |
| iPhone, in the **MIDIWeb Browser** app, Lightning camera adapter (with power) | yes, if the app allows the microphone | yes (tested with the official Samples page) |
| iPhone, Safari or Chrome | yes | no: no Web MIDI on iOS browsers |

On iPhone, iOS may list the FM-1 under the name of another USB MIDI device used on the same port before (LOOM-8
reports no USB serial number). The app finds LOOM-8 by asking every port, so the name doesn't matter.

## What it does

- **Record**: any audio input, with a channel picker (the FM-1's USB audio has the master on 1–2 and tracks 1–8 on
  3–10), and a running tape of the last 30 s so you can grab something after it happened.
- **Edit**: waveform with trim handles, trim silence (against the take's own noise floor), root note detection, loop
  and bars. Preview plays through the loudspeaker (on iPhone the input pauses while it plays).
- **Chop**: auto (the hits it hears, with a sensitivity) or 4/8/16/32 even slices; edit slices by tapping the
  waveform, tap a numbered slice to hear it. A chopped take goes to the FM-1 as one sample with its slice points (the
  slice engine, slice 1 on F3); **split into takes** makes one take per slice instead (kits, one-shots).
- **Look**: light, dark or auto theme (the ◐ button).
- **FM-1**: read the sample bank, see how full it is, add takes, remove samples, leave out or put back LOOM-8's own
  sounds, pick the quality, and send. Every send saves the bank as it was on this device first (Restore puts it back).
- **Offline**: installable from Chrome; takes and backups stay on the device (IndexedDB).

The bank format and the USB-MIDI protocol are LOOM-8's own code (`app/web/samples/loom_samples.js` and fm1-base's
`web/fm1ports.js`, MPL-2.0), fetched at the commit in [`UPSTREAM_COMMIT`](UPSTREAM_COMMIT); this app adds the
recorder, the editor and the phone UI. See [`docs/PROTOCOL.md`](docs/PROTOCOL.md) for the protocol.

## Layout

| Path | What |
|---|---|
| `web/` | The web app (no build step: ES modules). `web/tools/fetch-upstream.sh` fetches the upstream files into `web/vendor/`. |
| `web/tests/` | Node tests: the audio helpers, and the whole FM-1 flow (connect, read, add, send, restore, erase) against a simulated FM-1 behind a fake Web MIDI, using upstream's real code. |
| `swift/` | `LoomKit`, a Swift port of the bank, codec and protocol, with golden tests against upstream's JavaScript, kept for a possible native app. |
| `docs/PROTOCOL.md` | LOOM-8's USB-MIDI SysEx and sample bank format. |

```sh
web/tools/fetch-upstream.sh                     # once, and after changing UPSTREAM_COMMIT
python3 -m http.server -d web 8000              # then open http://localhost:8000
node --test 'web/tests/*.test.mjs'
(cd swift && swift test)                        # macOS 14+ or Linux, Swift 6
```

CI runs the web tests, the Swift tests on macOS and Linux, and a check that the Swift fixtures still match upstream.
Pushes to `main` that touch `web/` deploy the app to GitHub Pages.

## Sending to an FM-1

A send rewrites the FM-1's whole sample bank; the FM-1 goes quiet while it writes, so keep the cable in. The app saves
the bank as it was before every send (the last 10, under Backups on the FM-1 tab).

## License

MPL-2.0 (see `LICENSE`). Ported and fetched upstream files keep their copyright notices (Charles Vestal; fm1-base's
contributors).

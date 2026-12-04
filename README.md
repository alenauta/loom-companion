# LOOM-8 companion for iOS

An iPhone companion for [LOOM-8](https://github.com/charlesvestal/fm1-loom), Charles Vestal's custom firmware for
the M-VAVE FM-1. Goal: record a sound (the phone's mic, a line input, or the FM-1's own USB audio), trim it, and send
it to the FM-1's sample bank over USB, with no computer in between.

Unofficial; not affiliated with M-VAVE or with the LOOM-8 project.

## Status

| Part | State |
|---|---|
| [`docs/PROTOCOL.md`](docs/PROTOCOL.md): LOOM-8's USB-MIDI SysEx and sample bank format | written from upstream code |
| `LoomKit`: bank layout, IMA ADPCM, resampler, WAV, wavetables, `.loom8` backups, SysEx link, discovery | ported, tested in CI |
| `LoomMIDI`: CoreMIDI transport (Universal MIDI Packets) | ported, untested on hardware |
| `loomctl`: macOS command line (find, info, pull, list, export, build, push) | untested on hardware |
| iOS app (capture, editor, bank manager) | not started |

## Tests

`LoomKit` is a port of the upstream browser code (`app/web/samples/loom_samples.js`). Its tests compare against
fixtures that the upstream JavaScript itself generated (`tools/golden/gen.mjs`, pinned to the commit in
`tools/golden/UPSTREAM_COMMIT`): integer paths (bank images, ADPCM, SysEx frames) must match byte for byte, float
paths (resampling, wavetables) within a rounding. A simulated FM-1 covers the link: read, write, lost replies,
refusals and discovery.

```sh
swift test                      # macOS 14+ or Linux, Swift 6
UPSTREAM=../fm1-loom node tools/golden/gen.mjs Tests/LoomKitTests/Fixtures   # regenerate fixtures
```

CI (GitHub Actions) runs the tests on macOS and Linux and checks that the fixtures still match upstream.

## Writing to an FM-1

`loomctl push` and `LoomLink.sendBank` rewrite the FM-1's whole sample bank. `loomctl push` saves the current bank to
`bank-before-*.bin` first and refuses to run without `--yes`. The FM-1 goes quiet while it writes; keep the cable in.

## License

MPL-2.0 (see `LICENSE`). The ported files keep their upstream copyright notices (Charles Vestal; fm1-base's
contributors).

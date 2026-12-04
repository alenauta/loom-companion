# LOOM-8 USB-MIDI protocol (sample bank and user presets)

Extracted from upstream [charlesvestal/fm1-loom](https://github.com/charlesvestal/fm1-loom) at `0c03d2b`
(LOOM-8 firmware `app/samples.c`, `app/dsp/sample.h`; browser client `app/web/samples/loom_samples.js`;
fm1-base `web/fm1ports.js`; test double `tests/host/fake_fm1.mjs`). Re-check these files when upstream moves.

All traffic is SysEx over the FM-1's **USB** MIDI port. Bluetooth MIDI ports are never used for this
(the firmware answers nothing on them, and the web tools skip any port whose name contains `bluetooth`).

## 1. Discovery: the screen reader HELLO (fm1-base, every fm1-base firmware)

| Direction | Bytes |
|---|---|
| host -> device | `F0 7D 53 52 01 01 F7` (`SR_HELLO`, `SR_VER` = 1) |
| device -> host | `F0 7D 53 52 01 <ver> <name ASCII> 00 <words-url ASCII> F7` |

- Send it to every output paired with an input (up to 3 tries, 500 ms apart), never to Bluetooth ports.
- A reply with an empty name is a loopback echo, not a device.
- LOOM-8 answers with a name matching `^LOOM-8(\s|$)`, for example `LOOM-8 0.20.1`. Other fm1-base firmwares
  (X0X, Optimist, ...) answer with their own names. Only a LOOM-8 is sent the commands below.
- Usual FM-1 port names (case-insensitive substring): `fm-1 fm1 felucca ota composite sinco usb-midi optimist
  sloop melodee loom-8 loom8`. A port with a usual name that does not answer is an FM-1 in update mode, on
  M-VAVE firmware, or held by another app.
- No BYE is needed: the device stops by itself 5 s after the last HELLO.

## 2. LOOM-8 frames

```
request: F0 7D 46 4C <cmd> <args...> F7
reply:   F0 7D 46 4C <cmd> <data...> F7     (same cmd; every request is answered)
```

One request at a time; match the reply by `cmd`. Data bytes are 7-bit.

**Numbers** (`rp_num`/`rp_arg`): little-endian groups of 7 bits, a fixed number of groups
(offsets: 3 groups = 21 bits; lengths: 2 groups).

**pack7** (`rp_pack`, `loom_samples.pack7`): bytes in groups of up to 7, each group preceded by one byte
holding the groups' 8th bits (bit j = byte j of the group). 7 bytes -> 8. *Not* the bit-stream packing of
fm1-base's `companion.js`, which LOOM-8 does not use (`companion = false`).

## 3. Commands

| cmd | Name | Args | Reply data | Timeout (web) |
|---|---|---|---|---|
| 1 | INFO | - | name ASCII (max 24) `00`, 6 x `00` | |
| 25 | PING | - | `00` | 1000 ms, retry |
| 15 | SINFO | `from` | `2` (version), size KB (2 groups), used KB (2), count, from, k, then k x [name `00`, rate (3 groups), n (3 groups)] (k <= 12) | 3000 |
| 17 | READ | `0`, off (3), len (2) (len 1..224) | `0`, off (3), rc, pack7(bytes) | 3000, 3 tries |
| 11 | BEGIN | `0` | `0`, rc | 10000 |
| 12 | WRITE | `0`, off (3), pack7(<= 256 bytes) | `0`, off (3), rc | 5000, 4 tries |
| 16 | HDR | `0`, part, pack7(<= 320 bytes) | `0`, part, `0` | 3000 |
| 13 | END | `0` | `0`, rc | 20000 |
| 14 | ERASE | `0` | `0`, rc | 60000 |
| 29 / 31 | UPUT / KPUT | slot, fmt (2), pack7(preset or kit) | slot, rc | |
| 32 / 33 | UGET / KGET | slot | slot, rc, fmt (2), pack7(...) | |
| 30 / 34 | UNAMES / KNAMES | from / - | names list | |
| 28 | SOUND | track, preset (2) | loads a factory preset on a track | |
| 26 / 27 | PROF / BENCH | | profiler, debug only | |

A reply's last byte is its rc for WRITE, BEGIN, END and ERASE.

**Return codes:** 1 size or offset, 2 erasing, 3 writing, 4 bank not begun (or bank busy being written,
for READ), 5 header invalid, 6 data CRC mismatch, 7 no samples after scan, 8 an update-record mark ("AT" at
0xF06 of a sector of window 1) inside the data.

### Reading the bank

1. `SINFO 0`. Reply byte 0 must be `2`; byte 5 is the entry count (factory entries included). Count 0 = empty bank.
2. `READ` the header's used bytes (`64 + 45 * 40 = 1864`) from offset 0, 224 bytes per request.
3. Parse the header (section 4). Its count must equal SINFO's; `dataLen <= min(sizeField, 0x36000) - 2048`.
4. `READ` `dataLen` bytes from offset 2048; `crc32(data)` must equal the header CRC.

Never treat a failed read as "empty": the next write would replace the bank.

### Writing the bank (the whole bank, always)

```
BEGIN 0                                   (erases the header's sector, drops the live bank, audio silenced)
WRITE 0 off pack7(img[off..off+256])      for off = 2048, 2304, ... < img.length   (256-aligned)
HDR   0 part pack7(img[part*320 ..+320])  for part = 0 .. ceil(1864/320)-1 = 0..5   (of img[0..2048])
END   0                                   (validates magic/version/count/size/CRC, writes header, rescans)
```

The firmware erases each 4 KB sector when a WRITE lands on its first page. A lost WRITE reply may be retried
with the same bytes (idempotent). Keep the cable connected; a project save between frames spoils the staged
header (END then fails).

## 4. Bank image

Virtual address space of `BANK_SIZE = 0x1B000 + 0x17000 = 0x32000` (200 KB) over two flash windows:
window 0 = virtual `0x00000..0x1AFFF` (flash `0xC1000`), window 1 = virtual `0x1B000..0x31FFF` (flash `0xE5000`).

Header (2048 bytes, little-endian):

| Offset | Size | Field |
|---|---|---|
| 0 | 4 | magic `0x504D534C` ("LSMP") |
| 4 | 2 | version (3; 2 still read: checkpoints every 64) |
| 6 | 1 | entry count (1..45) |
| 7 | 1 | 0 |
| 8 | 4 | data length (bytes after the header) |
| 12 | 4 | CRC-32 (zlib) of the data |
| 16 | 4 | bank size (`0x32000`) |
| 64 + 40k | 40 | entry k |

Entry (40 bytes): name (12, NUL-padded, max 11 chars `[a-z0-9 _.-]`), ADPCM offset (u32), checkpoints offset
(u32), n samples (u32), loop start (u32), loop end (u32), root note, flags (`1` factory, `2` wavetable),
bars (0..16), slice count (0 or 2..32), rate (u16, 4000..48000 Hz).

- Up to 32 user entries plus 13 factory entries (flag 1). Wavetables (flag 2) are user entries holding raw
  int8 frames of 128 samples, no checkpoints, n = byte length, rate field 22050.
- Audio: IMA ADPCM, low nibble first, starting state (pred 0, idx 0). A checkpoint (u32: `pred & 0xFFFF |
  idx << 16`) holds the decoder state before every 128th sample.
- Slice points: `ncut` u16 values (fractions of 65536, first 0, each slice >= 64 samples) padded to
  `(2*ncut + 3) & ~3` bytes, immediately before the checkpoints, in the same window.
- Layout: blobs are placed from offset 2048, 4-byte aligned; a checkpoint blob never crosses a window, and its
  ADPCM may run into the next window but not past it. The writer pads a blob by 4 bytes and retries when an
  "AT" mark would land at `0xF06` of a window-1 sector inside the data.

## 5. `.loom8` backup file (for reading only, so far)

`"LM8B"` + fm1-base backup (u16 record count at offset 6, records from offset 16: 8-byte head with u16 length
at +2, then data), then a u32 CRC, then sections: tag (4 ASCII), u32 length, bytes, u32 CRC-32. Section
`LSMP` is a sample-bank image. Taking and restoring backups over MIDI uses fm1-base's backup protocol
(`RS_REQ 0x41`, `BU_REQ 0x42`, `BU_END 0x43`, `base/web/backup/index.html`) and is not ported yet.

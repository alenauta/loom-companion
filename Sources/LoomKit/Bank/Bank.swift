// SPDX-License-Identifier: MPL-2.0
// Ported from charlesvestal/fm1-loom app/web/samples/loom_samples.js (sampleio.user_bank, loom_samples.build)
// (Copyright (C) 2026 Charles Vestal).

public struct SampleLoop: Equatable, Sendable {
    public var start: Int
    public var end: Int
    public init(_ start: Int, _ end: Int) {
        self.start = start
        self.end = end
    }
}

/// One entry of the bank, ready to be laid out.
public struct BankSample: Equatable, Sendable {
    public enum Audio: Equatable, Sendable {
        /// 16-bit samples at `rate`, encoded when the bank is built.
        case pcm([Int16])
        /// As stored in a bank read back: checkpoints and ADPCM, kept as they are.
        case stored(checkpoints: [UInt8], adpcm: [UInt8], count: Int)
        /// A jacquard wavetable: int8 frames of 128 samples.
        case wavetable([UInt8])
    }

    public var name: String
    public var audio: Audio
    public var root: Int
    public var loop: SampleLoop?
    public var bars: Int
    public var rate: Int
    public var flags: UInt8
    public var cuts: [Int]?

    public init(name: String, audio: Audio, root: Int = 60, loop: SampleLoop? = nil, bars: Int = 0,
                rate: Int, flags: UInt8 = 0, cuts: [Int]? = nil) {
        self.name = name
        self.audio = audio
        self.root = root
        self.loop = loop
        self.bars = bars
        self.rate = rate
        self.flags = flags
        self.cuts = cuts
    }

    public var isFactory: Bool { flags & BankLayout.flagFactory != 0 }
    public var isWavetable: Bool { flags & BankLayout.flagWavetable != 0 }

    /// Samples (or wavetable bytes) it holds.
    public var count: Int {
        switch audio {
        case let .pcm(s): s.count
        case let .stored(_, _, n): n
        case let .wavetable(b): b.count
        }
    }

    /// Bytes it takes in the bank (without alignment between entries).
    public var bytes: Int {
        if case let .wavetable(b) = audio { return b.count }
        return BankLayout.sampleBytes(n: count, cuts: cuts?.count ?? 0)
    }

    /// A new wavetable entry.
    public static func wavetable(name: String, frames: [UInt8]) -> BankSample {
        BankSample(name: name, audio: .wavetable(frames), rate: BankLayout.wavetableRate,
                   flags: BankLayout.flagWavetable)
    }

    /// Its 16-bit samples (decoded when stored), for previews and re-encoding.
    public var pcm: [Int16] {
        switch audio {
        case let .pcm(s): s
        case let .stored(_, adpcm, n): IMAADPCM.decode(adpcm, count: n)
        case let .wavetable(b): b.map { Int16(Int8(bitPattern: $0)) << 8 }
        }
    }
}

public enum BankError: Error, Equatable, CustomStringConvertible {
    case tooLong(String)
    case count(String)
    case invalid(String)
    case cuts(sample: String)

    public var description: String {
        switch self {
        case let .tooLong(s), let .count(s), let .invalid(s): s
        case let .cuts(name):
            "\(name): a slice is too short at this quality, or its slice points aren't valid (2..\(Cuts.maxCount) slices, the first at 0, each at least \(Cuts.minSamples) samples)"
        }
    }
}

/// A bank header's entry.
public struct BankEntry: Equatable, Sendable {
    public var name: String
    public var adpcmOffset: Int
    public var checkpointOffset: Int
    public var count: Int
    public var loopStart: Int
    public var loopEnd: Int
    public var root: Int
    public var flags: UInt8
    public var bars: Int
    public var cutCount: Int
    public var rate: Int
}

public struct BankHeader: Equatable, Sendable {
    public var count: Int
    public var version: Int
    public var dataLength: Int
    public var crc: UInt32
    public var size: Int
    public var entries: [BankEntry]
}

public enum Bank {
    // MARK: layout

    struct TooLongSignal: Error {}

    static func place(_ blobs: [([UInt8], [UInt8])], pad: [Int]) throws -> (spots: [(Int, Int)], end: Int) {
        let r0 = BankLayout.regions.count
        let starts = BankLayout.regionStarts + [BankLayout.size]
        var out: [(Int, Int)] = []
        var v = BankLayout.headerSize
        for (k, (ckb, adpb)) in blobs.enumerated() {
            v = (v + pad[k] + 3) & ~3
            var a = 0
            while true {
                let r = BankLayout.regionOf(v)
                if r >= r0 { throw TooLongSignal() }
                if v + ckb.count > starts[r + 1] {
                    v = starts[r + 1]
                    continue
                }
                a = v + ckb.count
                let ra = a < BankLayout.size ? BankLayout.regionOf(a) : r0
                if ra >= r0 || a + adpb.count > starts[min(ra + 2, r0)] {
                    if ra + 1 >= r0 { throw TooLongSignal() }
                    v = starts[ra + 1]
                    continue
                }
                break
            }
            out.append((v, a))
            v = a + adpb.count
        }
        if v > BankLayout.size { throw TooLongSignal() }
        return (out, v)
    }

    /// Update-record marks ("AT" at 0xF06 of a sector of window 1) inside the image's first `end` bytes.
    static func marks(_ img: [UInt8], end: Int) -> [Int] {
        var out: [Int] = []
        for r in BankLayout.markRegions {
            for sec in stride(from: 0, to: BankLayout.regions[r].size, by: 0x1000) {
                let v = BankLayout.regionStarts[r] + sec + BankLayout.recordMark
                if v + 2 <= end && img[v] == 0x41 && img[v + 1] == 0x54 { out.append(v) }
            }
        }
        return out
    }

    /// The part that comes first in the bank (slice starts, then checkpoints), and the ADPCM or wavetable bytes.
    static func blob(_ smp: BankSample) -> ([UInt8], [UInt8]) {
        let ckb: [UInt8], adpb: [UInt8]
        switch smp.audio {
        case let .wavetable(b): return ([], b)
        case let .stored(c, a, _): (ckb, adpb) = (c, a)
        case let .pcm(s):
            let e = IMAADPCM.encode(s)
            (ckb, adpb) = (e.checkpointBytes, e.adpcm)
        }
        guard let cuts = smp.cuts, !cuts.isEmpty else { return (ckb, adpb) }
        var b = [UInt8](repeating: 0, count: Cuts.bytes(cuts.count) + ckb.count)
        for (k, f) in cuts.enumerated() {
            b[2 * k] = UInt8(f & 255)
            b[2 * k + 1] = UInt8(f >> 8)
        }
        b.replaceSubrange(Cuts.bytes(cuts.count)..<b.count, with: ckb)
        return (b, adpb)
    }

    /// `sampleio.user_bank`: the bank's image (header + data, not padded to the bank's size).
    public static func image(_ samples: [BankSample]) throws -> [UInt8] {
        let own = samples.filter { !$0.isFactory }.count
        if samples.isEmpty || own > BankLayout.userSlots || samples.count - own > BankLayout.factoryEntries {
            throw BankError.count("1..\(BankLayout.userSlots) samples in the bank (and the factory set's \(BankLayout.factoryEntries))")
        }
        struct Meta { var name: String; var n, ls, le, root: Int; var flags: UInt8; var bars, rate, ncut: Int }
        var blobs: [([UInt8], [UInt8])] = []
        var meta: [Meta] = []
        for smp in samples {
            if smp.isWavetable {
                let b = blob(smp)
                blobs.append(b)
                meta.append(Meta(name: SampleNames.clean(smp.name), n: b.1.count, ls: 0, le: 0, root: 60,
                                 flags: smp.flags, bars: 0, rate: BankLayout.wavetableRate, ncut: 0))
                continue
            }
            let n = smp.count
            if !(0...BankLayout.maxBars).contains(smp.bars) {
                throw BankError.invalid("\(smp.name): \(smp.bars) bars (0..\(BankLayout.maxBars))")
            }
            if !(4000...48000).contains(smp.rate) { throw BankError.invalid("\(smp.name): \(smp.rate) Hz (4000..48000)") }
            if n == 0 { throw BankError.invalid("\(smp.name): no audio") }
            if !Cuts.valid(smp.cuts, n: n) { throw BankError.cuts(sample: smp.name) }
            blobs.append(blob(smp))
            var ls = smp.loop?.start ?? 0, le = smp.loop?.end ?? 0
            le = min(le, n)
            if le <= ls { (ls, le) = (0, 0) }
            meta.append(Meta(name: SampleNames.clean(smp.name), n: n, ls: ls, le: le, root: max(0, min(127, smp.root)),
                             flags: smp.flags, bars: smp.bars, rate: smp.rate, ncut: smp.cuts?.count ?? 0))
        }
        var pad = [Int](repeating: 0, count: blobs.count)
        var placed: (spots: [(Int, Int)], end: Int) = ([], 0)
        var img: [UInt8] = []
        var t = 0
        while true {
            if t >= 4096 { throw BankError.invalid("could not keep the update record's mark out of the bank") }
            t += 1
            do { placed = try place(blobs, pad: pad) } catch is TooLongSignal {
                let used = blobs.reduce(0) { $0 + $1.0.count + $1.1.count }
                throw BankError.tooLong("too long: \(used) B, the bank holds \(BankLayout.maxData) B")
            }
            img = [UInt8](repeating: 0xFF, count: placed.end)
            for (k, (ckb, adpb)) in blobs.enumerated() {
                img.replaceSubrange(placed.spots[k].0..<(placed.spots[k].0 + ckb.count), with: ckb)
                img.replaceSubrange(placed.spots[k].1..<(placed.spots[k].1 + adpb.count), with: adpb)
            }
            let mk = marks(img, end: placed.end)
            guard let first = mk.first else { break }
            guard let k = placed.spots.indices.first(where: { i in
                placed.spots[i].0 <= first && first < placed.spots[i].1 + blobs[i].1.count
            }) else { throw BankError.invalid("an update record's mark outside the samples") }
            pad[k] += 4
        }
        let data = Array(img[BankLayout.headerSize...])
        var hdr = [UInt8](repeating: 0, count: BankLayout.headerSize)
        LE.put32(&hdr, 0, BankLayout.magic)
        LE.put16(&hdr, 4, BankLayout.version)
        hdr[6] = UInt8(meta.count)
        hdr[7] = 0
        LE.put32(&hdr, 8, UInt32(data.count))
        LE.put32(&hdr, 12, CRC32.checksum(data))
        LE.put32(&hdr, 16, UInt32(BankLayout.size))
        for (k, m) in meta.enumerated() {
            let o = BankLayout.firstEntry + k * BankLayout.entrySize
            for (i, c) in m.name.utf8.enumerated() { hdr[o + i] = c }
            LE.put32(&hdr, o + 12, UInt32(placed.spots[k].1))
            LE.put32(&hdr, o + 16, UInt32(placed.spots[k].0 + (m.ncut > 0 ? Cuts.bytes(m.ncut) : 0)))
            LE.put32(&hdr, o + 20, UInt32(m.n))
            LE.put32(&hdr, o + 24, UInt32(m.ls))
            LE.put32(&hdr, o + 28, UInt32(m.le))
            hdr[o + 32] = UInt8(m.root)
            hdr[o + 33] = m.flags
            hdr[o + 34] = UInt8(m.bars)
            hdr[o + 35] = UInt8(m.ncut)
            LE.put16(&hdr, o + 36, m.rate)
        }
        return hdr + data
    }

    // MARK: reading

    /// A bank header's fields and entries, nil when it isn't one.
    public static func parseHeader(_ hdr: [UInt8]) -> BankHeader? {
        guard hdr.count >= BankLayout.firstEntry, LE.u32(hdr, 0) == BankLayout.magic else { return nil }
        let ver = LE.u16(hdr, 4)
        guard ver == 2 || ver == 3 else { return nil }
        let count = Int(hdr[6])
        guard count <= BankLayout.entries, hdr.count >= BankLayout.firstEntry + count * BankLayout.entrySize else { return nil }
        let entries = (0..<count).map { k -> BankEntry in
            let o = BankLayout.firstEntry + k * BankLayout.entrySize
            var name = ""
            for i in 0..<BankLayout.nameLength {
                if hdr[o + i] == 0 { break }
                name.append(Character(Unicode.Scalar(hdr[o + i])))
            }
            return BankEntry(name: name, adpcmOffset: Int(LE.u32(hdr, o + 12)), checkpointOffset: Int(LE.u32(hdr, o + 16)),
                             count: Int(LE.u32(hdr, o + 20)), loopStart: Int(LE.u32(hdr, o + 24)),
                             loopEnd: Int(LE.u32(hdr, o + 28)), root: Int(hdr[o + 32]), flags: hdr[o + 33],
                             bars: Int(hdr[o + 34]), cutCount: Int(hdr[o + 35]), rate: LE.u16(hdr, o + 36))
        }
        return BankHeader(count: count, version: ver, dataLength: Int(LE.u32(hdr, 8)), crc: LE.u32(hdr, 12),
                          size: Int(LE.u32(hdr, 16)), entries: entries)
    }

    /// The samples of a bank image, kept as stored (a version 2 bank's checkpoints thinned to version 3's).
    public static func samples(in img: [UInt8]) -> [BankSample] {
        guard let h = parseHeader(Array(img.prefix(BankLayout.headerSize))) else { return [] }
        let blk = h.version == 2 ? BankLayout.blockV2 : BankLayout.block
        var out: [BankSample] = []
        for e in h.entries { out.append(sample(e, in: img, block: blk)) }
        return out
    }

    /// Bytes of the image, clamped to it.
    static func slice(_ img: [UInt8], _ from: Int, _ n: Int) -> [UInt8] {
        let lo = min(max(0, from), img.count)
        let hi = min(img.count, max(lo, from + n))
        return Array(img[lo..<hi])
    }

    /// One entry's sample, as stored.
    static func sample(_ e: BankEntry, in img: [UInt8], block blk: Int) -> BankSample {
        if e.flags & BankLayout.flagWavetable != 0 {
            let frames = slice(img, e.adpcmOffset, e.count)
            return BankSample(name: e.name, audio: .wavetable(frames), root: 60, bars: 0,
                              rate: BankLayout.wavetableRate, flags: e.flags)
        }
        let blocks = (e.count + blk - 1) / blk
        var ckb = slice(img, e.checkpointOffset, blocks * 4)
        if blk != BankLayout.block {                       // (version 2: every other checkpoint, none lost)
            let step = BankLayout.block / blk
            let kept = (e.count + BankLayout.block - 1) / BankLayout.block
            var thinned = [UInt8](repeating: 0, count: kept * 4)
            for i in 0..<kept {
                let from = i * step * 4
                if from + 4 > ckb.count { break }
                for j in 0..<4 { thinned[i * 4 + j] = ckb[from + j] }
            }
            ckb = thinned
        }
        let adpcm = slice(img, e.adpcmOffset, (e.count + 1) >> 1)
        let loop: SampleLoop? = e.loopEnd > e.loopStart ? SampleLoop(e.loopStart, e.loopEnd) : nil
        return BankSample(name: e.name, audio: .stored(checkpoints: ckb, adpcm: adpcm, count: e.count),
                          root: e.root, loop: loop, bars: e.bars, rate: e.rate, flags: e.flags,
                          cuts: storedCuts(e, in: img, block: blk))
    }

    /// An entry's own slice points, if the firmware would take them (`dsp/sample.c` cuts_ok): a version 3 bank,
    /// 2..32 valid points, in the checkpoints' window.
    static func storedCuts(_ e: BankEntry, in img: [UInt8], block blk: Int) -> [Int]? {
        let at = e.checkpointOffset - Cuts.bytes(e.cutCount)
        guard blk == BankLayout.block, e.cutCount >= 2, e.cutCount <= Cuts.maxCount, at >= BankLayout.headerSize,
              BankLayout.regionOf(at) == BankLayout.regionOf(e.checkpointOffset),
              at + 2 * e.cutCount <= img.count else { return nil }
        var c: [Int] = []
        for k in 0..<e.cutCount {
            let lo = Int(img[at + 2 * k])
            let hi = Int(img[at + 2 * k + 1])
            c.append(lo | hi << 8)
        }
        return Cuts.valid(c, n: e.count) ? c : nil
    }
}

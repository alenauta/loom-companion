// SPDX-License-Identifier: MPL-2.0
// Ported from charlesvestal/fm1-loom app/web/samples/loom_samples.js and app/dsp/sample.h
// (Copyright (C) 2026 Charles Vestal).

/// The sample bank's fixed layout (bank version 3, LOOM-8 0.19 and later).
public enum BankLayout {
    public static let rates = [11025, 16000, 22050, 32000]
    /// The rates tried, best first, when a new sample's rate is left to the bank builder.
    public static let autoRates = [22050, 16000, 11025]
    /// Samples per checkpoint (version 3) and in a version 2 bank.
    public static let block = 128
    public static let blockV2 = 64
    /// The bank's flash windows: (flash offset, size). Virtual offsets run through them in order.
    public static let regions: [(flash: Int, size: Int)] = [(0xC1000, 0x1B000), (0xE5000, 0x17000)]
    /// The windows an update record's "AT" mark can be in, and its place in a sector.
    static let markRegions = [1]
    static let recordMark = 0xF06
    public static let size = regions.reduce(0) { $0 + $1.size }          // 0x32000, 200 KB
    public static let headerSize = 2048
    public static let maxData = size - headerSize
    public static let userSlots = 32
    public static let version = 3
    public static let factoryEntries = 13
    public static let entries = userSlots + factoryEntries
    public static let flagFactory: UInt8 = 0x01
    public static let flagWavetable: UInt8 = 0x02
    public static let wavetableFrame = 128
    public static let wavetableRate = 22050
    public static let firstEntry = 64
    public static let entrySize = 40
    public static let magic: UInt32 = 0x504D_534C              // "LSMP"
    public static let nameLength = 12
    public static let maxBars = 16
    public static let loopRoot = 53
    /// The header bytes the FM-1 keeps and an upload stages.
    public static let headerUsed = firstEntry + entries * entrySize
    /// An upload's header part (SMP_HDR) and their count.
    public static let headerPart = 320
    public static let headerParts = (headerUsed + headerPart - 1) / headerPart
    /// SMP_READ's bytes per reply.
    public static let readMax = 224
    /// The largest bank a header may claim when read back (216 KB, before 0.19).
    public static let oldSizeMax = 0x36000

    static let regionStarts: [Int] = {
        var out: [Int] = []
        var v = 0
        for r in regions {
            out.append(v)
            v += r.size
        }
        return out
    }()

    /// The window a virtual offset is in, or `regions.count` when it is past the bank.
    static func regionOf(_ v: Int) -> Int {
        for r in 0..<regions.count where regionStarts[r] <= v && v < regionStarts[r] + regions[r].size { return r }
        return regions.count
    }

    /// Bytes a sample takes: slice starts, checkpoints and ADPCM, each rounded to 4.
    public static func sampleBytes(n: Int, cuts: Int = 0) -> Int {
        Cuts.bytes(cuts) + (n + block - 1) / block * 4 + ((n + 1) / 2 + 3) / 4 * 4
    }

    public static func bytesPerSecond(rate: Int) -> Double { Double(rate) * (0.5 + 4.0 / Double(block)) }
}

/// A sample's own slice points (`dsp/sample.h` smp_cut_at): each slice's start as a fraction of 65536 of the
/// length, the first 0. Every function returns new points and never edits its input.
public enum Cuts {
    public static let maxCount = 32
    public static let minSamples = 64

    /// Bytes the starts take in the bank: u16 each, padded to 4.
    public static func bytes(_ count: Int) -> Int { (2 * count + 3) & ~3 }

    /// The start of a slice in samples: floor(f * n / 65536), as the firmware computes it.
    public static func at(_ f: Int, _ n: Int) -> Int { Int((Double(f) * Double(n) / 65536).rounded(.down)) }

    public static func valid(_ cuts: [Int]?, n: Int) -> Bool {
        guard let cuts, !cuts.isEmpty else { return true }
        if cuts.count < 2 || cuts.count > maxCount || cuts[0] != 0 { return false }
        for (k, f) in cuts.enumerated() {
            if f < 0 || f >= 65536 { return false }
            let next = k + 1 < cuts.count ? at(cuts[k + 1], n) : n
            if next - at(f, n) < minSamples { return false }
        }
        return true
    }

    /// The points of `count` even slices, nil if one would be too short.
    public static func even(_ count: Int, n: Int) -> [Int]? {
        let c = (0..<count).map { $0 * 65536 / count }
        return valid(c, n: n) ? c : nil
    }

    /// A point added at f (rounded), nil if it can't be there.
    public static func adding(_ cuts: [Int]?, _ f: Double, n: Int) -> [Int]? {
        guard f.isFinite else { return nil }
        let old = (cuts?.isEmpty ?? true) ? [0] : cuts!
        let c = Array(Set(old + [Int(jsRound(f))])).sorted()
        return c.count > old.count && valid(c, n: n) ? c : nil
    }

    /// The least and the most that point k (not the first) of valid points can be.
    public static func range(_ cuts: [Int], _ k: Int, n: Int) -> (Int, Int) {
        let gap = Int((Double((minSamples + 1) * 65536) / Double(n)).rounded(.up))
        let next = k + 1 < cuts.count ? cuts[k + 1] : 65536
        return (min(cuts[k], cuts[k - 1] + gap), max(cuts[k], next - gap))
    }

    /// Point k (not the first) moved to f, stopped at its neighbours.
    public static func moving(_ cuts: [Int]?, _ k: Int, to f: Double, n: Int) -> [Int]? {
        guard let cuts, k >= 1, k < cuts.count else { return cuts }
        let (lo, hi) = range(cuts, k, n: n)
        var c = cuts
        c[k] = max(lo, min(hi, Int(jsRound(f))))
        return valid(c, n: n) ? c : cuts
    }

    /// Point k (not the first) removed; removing the last movable one leaves none.
    public static func removing(_ cuts: [Int]?, _ k: Int) -> [Int]? {
        guard let cuts, k >= 1, k < cuts.count else { return cuts }
        return cuts.count > 2 ? cuts.enumerated().filter { $0.offset != k }.map(\.element) : nil
    }
}

/// JavaScript's Math.round: halves go up (towards +infinity).
@inline(__always) func jsRound(_ x: Double) -> Double { (x + 0.5).rounded(.down) }

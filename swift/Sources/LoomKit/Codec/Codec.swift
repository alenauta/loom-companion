// SPDX-License-Identifier: MPL-2.0
// Ported from charlesvestal/fm1-loom app/web/samples/loom_samples.js (tools/sampleio.py's numpy path)
// (Copyright (C) 2026 Charles Vestal). Keep sampleio.py's order of floating-point operations when touching these:
// the golden tests compare against the upstream JavaScript.
import Foundation

/// IMA ADPCM as LOOM-8 stores it: low nibble first, starting at (pred 0, index 0), with the decoder's state saved
/// before every `BankLayout.block`-th sample.
public enum IMAADPCM {
    static let stepTable: [Int] = [
        7, 8, 9, 10, 11, 12, 13, 14, 16, 17,
        19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
        50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
        130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
        337, 371, 408, 449, 494, 544, 598, 658, 724, 796,
        876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
        2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358,
        5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
        15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
    ]
    static let indexTable = [-1, -1, -1, -1, 2, 4, 6, 8]
    static let bits: [(bit: Int, shift: Int)] = [(4, 0), (2, 1), (1, 2)]

    @inline(__always) static func next(_ pred: Int, _ idx: Int, _ code: Int) -> (Int, Int) {
        let step = stepTable[idx]
        var d = step >> 3
        for (bit, shift) in bits where code & bit != 0 { d += step >> shift }
        let p = max(-32768, min(32767, code & 8 != 0 ? pred - d : pred + d))
        return (p, max(0, min(88, idx + indexTable[code & 7])))
    }

    public struct Encoded: Equatable, Sendable {
        public var adpcm: [UInt8]
        /// The decoder's state (`pred & 0xFFFF | idx << 16`) before every block.
        public var checkpoints: [UInt32]

        /// The checkpoints as the bank stores them (u32 little-endian).
        public var checkpointBytes: [UInt8] {
            var b = [UInt8](repeating: 0, count: checkpoints.count * 4)
            for (i, c) in checkpoints.enumerated() { LE.put32(&b, i * 4, c) }
            return b
        }
    }

    public static func encode(_ s: [Int16]) -> Encoded {
        var pred = 0, idx = 0
        var adpcm = [UInt8](repeating: 0, count: (s.count + 1) >> 1)
        var ck = [UInt32](repeating: 0, count: (s.count + BankLayout.block - 1) / BankLayout.block)
        for (n, x16) in s.enumerated() {
            let x = Int(x16)
            if n % BankLayout.block == 0 {
                ck[n / BankLayout.block] = UInt32(pred & 0xFFFF) | UInt32(idx) << 16
            }
            let step = stepTable[idx]
            var left = abs(x - pred)
            var code = x < pred ? 8 : 0
            for (bit, shift) in bits where left >= step >> shift {
                code |= bit
                left -= step >> shift
            }
            adpcm[n >> 1] |= UInt8(code << (4 * (n & 1)))
            (pred, idx) = next(pred, idx, code)
        }
        return Encoded(adpcm: adpcm, checkpoints: ck)
    }

    /// The firmware's decoder (`dsp/sample.c`), from the start.
    public static func decode(_ b: [UInt8], count n: Int) -> [Int16] {
        var out = [Int16](repeating: 0, count: n)
        var pred = 0, idx = 0
        for i in 0..<n {
            (pred, idx) = next(pred, idx, Int(b[i >> 1] >> UInt8(4 * (i & 1))) & 15)
            out[i] = Int16(pred)
        }
        return out
    }
}

/// Resampling and level, as `sampleio.py` prepares a sample for the bank.
public enum SampleDSP {
    /// `numpy.convolve(a, h, mode="same")`.
    static func convolveSame(_ a: [Double], _ h: [Double]) -> [Double] {
        let n = a.count, m = h.count, l = max(n, m), off = (min(n, m) - 1) >> 1
        var out = [Double](repeating: 0, count: l)
        a.withUnsafeBufferPointer { a in
            h.withUnsafeBufferPointer { h in
                for i in 0..<l {
                    let k = i + off
                    var acc = 0.0
                    let j0 = max(0, k - n + 1), j1 = min(m - 1, k)
                    if j0 <= j1 {
                        for j in j0...j1 { acc += a[k - j] * h[j] }
                    }
                    out[i] = acc
                }
            }
        }
        return out
    }

    static func sinc(_ x: Double) -> Double {
        if x == 0 { return 1.0 }
        let y = Double.pi * x
        return sin(y) / y
    }

    /// `numpy.blackman`.
    static func blackman(_ m: Int) -> [Double] {
        if m == 1 { return [1] }
        return (0..<m).map { i in
            let n = Double(1 - m + 2 * i)
            return 0.42 + 0.5 * cos(Double.pi * n / Double(m - 1)) + 0.08 * cos(2.0 * Double.pi * n / Double(m - 1))
        }
    }

    /// Down: a windowed-sinc low-pass at 90 % of the new half rate, then linear interpolation (`sampleio.resample`).
    public static func resample(_ x: [Double], from sr: Int, to: Int) -> [Double] {
        if sr == to { return x }
        var a = x
        if a.count <= 1 { return [] }
        if to < sr {
            let fc = 0.45 * Double(to) / Double(sr)
            let half = Int((8.0 / fc).rounded(.up)), m = 2 * half + 1
            let w = blackman(m)
            var h = [Double](repeating: 0, count: m)
            for i in 0..<m {
                let t = Double(i - half)
                h[i] = 2.0 * fc * sinc(2.0 * fc * t) * w[i]
            }
            var sum = 0.0
            for v in h { sum += v }
            for i in 0..<m { h[i] /= sum }
            a = convolveSame(a, h)
        }
        let n = Int((Double(a.count - 1) * Double(to) / Double(sr)).rounded(.up))
        let step = Double(sr) / Double(to), last = a.count - 1
        var out = [Double](repeating: 0, count: n)
        for i in 0..<n {
            let p = Double(i) * step, j = Int(p.rounded(.down))
            out[i] = j >= last ? a[last] : (a[j + 1] - a[j]) * (p - Double(j)) + a[j]
        }
        return out
    }

    /// The number of samples `resample` makes of n at sr for the rate `to`.
    public static func resampledLength(_ n: Int, from sr: Int, to: Int) -> Int {
        if sr == to { return n }
        if n <= 1 { return 0 }
        let len = to < sr ? max(n, 2 * Int((8.0 / (0.45 * Double(to) / Double(sr))).rounded(.up)) + 1) : n
        return Int((Double(len - 1) * Double(to) / Double(sr)).rounded(.up))
    }

    /// The pre-emphasis the playback's linear interpolation takes back off (`sampleio.EMPHASIS`).
    static let emphasisKernel: [Double] = [0.0517, -0.21, 1.3362, -0.21, 0.0517].map { $0 / 1.0196 }
    public static func emphasis(_ x: [Double]) -> [Double] { convolveSame(x, emphasisKernel) }

    /// Python's round(): halves to even.
    static func roundHalfEven(_ v: Double) -> Double {
        let f = v.rounded(.down), d = v - f
        if d > 0.5 { return f + 1 }
        if d < 0.5 { return f }
        return f.truncatingRemainder(dividingBy: 2) == 0 ? f : f + 1
    }

    /// `sampleio.to_int16`: the peak normalised to `peakTo`.
    public static func toInt16(_ x: [Double], peakTo: Double = 30000) -> [Int16] {
        var pk = 1e-9
        for v in x where abs(v) > pk { pk = abs(v) }
        return x.map { Int16(max(-32768, min(32767, roundHalfEven($0 / pk * peakTo)))) }
    }

    /// A file's samples at a bank rate (`loom_samples.at_rate`), with its loop moved to that rate.
    public static func atRate(_ x: [Double], from sr: Int, loop: (Int, Int)?, rate: Int) -> (s: [Int16], loop: (Int, Int)?) {
        let s = toInt16(emphasis(resample(x, from: sr, to: rate)))
        let lp = loop.map { l in
            (Int((Double(l.0) * Double(rate) / Double(sr)).rounded(.towardZero)),
             Int((Double(l.1 + 1) * Double(rate) / Double(sr)).rounded(.towardZero)))
        }
        return (s, lp)
    }

    public static func lengthAt(_ nx: Int, from sr: Int, rate: Int) -> Int {
        Int((Double(nx) * Double(rate) / Double(sr)).rounded(.towardZero))
    }
}

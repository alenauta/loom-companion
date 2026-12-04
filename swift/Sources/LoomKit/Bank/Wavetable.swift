// SPDX-License-Identifier: MPL-2.0
// Ported from charlesvestal/fm1-loom app/web/samples/loom_samples.js (sampleio.wavetable_of)
// (Copyright (C) 2026 Charles Vestal).
import Foundation

public enum Wavetable {
    /// Python's round() on the values the table builder rounds (halves to even).
    static func roundEven(_ x: Double) -> Double {
        abs(x.truncatingRemainder(dividingBy: 1)) == 0.5 ? 2 * jsRound(x / 2) : jsRound(x)
    }

    /// A WAV as a wavetable for jacquard: its frames (the `clm ` chunk's `<!>2048` as Serum and Vital write it;
    /// else 2048 when the length is a multiple; else the whole file is one cycle), up to `frames` picked evenly,
    /// each band-limited to 128 samples (harmonics 1..63), the table's peak at full scale. Returns int8 bytes,
    /// frames x 128 (a single cycle is stored twice).
    public static func from(wav data: Data, frames: Int = 16) throws -> [UInt8] {
        let b = [UInt8](data)
        var size = 0
        var i = 12
        while i + 8 <= b.count {
            let id = String(decoding: b[i..<i + 4], as: UTF8.self)
            let n = Int(LE.u32(b, i + 4))
            if id == "clm " {
                let end = min(b.count, i + 8 + min(n, 64))
                let text = String(bytes: b[(i + 8)..<end], encoding: .isoLatin1) ?? ""
                if let r = text.range(of: "<!>[0-9]+", options: .regularExpression) {
                    size = Int(text[r].dropFirst(3)) ?? 0
                }
                break
            }
            i += 8 + n + (n & 1)
        }
        let x = try WAV.read(data).samples
        if size == 0 { size = x.count >= 2048 && x.count % 2048 == 0 ? 2048 : x.count }
        let m = size > 0 ? x.count / size : 0
        if m < 1 { throw WAVError.tooShort(size) }
        let pick: [Int] = m <= frames
            ? Array(0..<m)
            : (0..<frames).map { k in Int(roundEven(Double(k * (m - 1)) / Double(frames - 1))) }
        let wt = BankLayout.wavetableFrame
        var out: [[Double]] = pick.map { j in
            let f = Array(x[(j * size)..<((j + 1) * size)])
            var y = [Double](repeating: 0, count: wt)
            for k in 1..<(wt / 2) {
                var re = 0.0, im = 0.0
                for t in 0..<size {
                    let a = 2 * Double.pi * Double(k) * Double(t) / Double(size)
                    re += f[t] * cos(a)
                    im -= f[t] * sin(a)
                }
                for n in 0..<wt {
                    let a = 2 * Double.pi * Double(k) * Double(n) / Double(wt)
                    y[n] += 2 / Double(size) * (re * cos(a) - im * sin(a))
                }
            }
            return y
        }
        if out.count == 1 { out.append(out[0]) }
        let peak = out.map { $0.map(abs).max() ?? 0 }.max() ?? 0
        if !(peak > 0) { throw WAVError.silent }
        var r = [UInt8](repeating: 0, count: out.count * wt)
        for (fi, y) in out.enumerated() {
            for (n, v) in y.enumerated() {
                r[fi * wt + n] = UInt8(bitPattern: Int8(clamping: Int(roundEven(v / peak * 127))))
            }
        }
        return r
    }
}

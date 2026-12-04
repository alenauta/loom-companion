// SPDX-License-Identifier: MPL-2.0
// readWAV ported from charlesvestal/fm1-loom app/web/samples/loom_samples.js (sampleio.read_any_wav)
// (Copyright (C) 2026 Charles Vestal).
import Foundation

public struct WAVAudio: Sendable {
    public var rate: Int
    /// Mono samples in -1...1 (channels averaged).
    public var samples: [Double]
    /// The first `smpl` loop (start, end), if any.
    public var loop: (Int, Int)?

    public init(rate: Int, samples: [Double], loop: (Int, Int)? = nil) {
        self.rate = rate
        self.samples = samples
        self.loop = loop
    }
}

public enum WAVError: Error, Equatable, CustomStringConvertible {
    case notWAV, noFormat, unsupported(tag: Int, bits: Int), tooShort(Int), silent

    public var description: String {
        switch self {
        case .notWAV: "not a WAV file"
        case .noFormat: "WAV without a fmt chunk"
        case let .unsupported(tag, bits): "unsupported WAV (tag \(tag), \(bits) bit)"
        case let .tooShort(size): "shorter than a frame of \(size)"
        case .silent: "silent"
        }
    }
}

public enum WAV {
    static func chunks(_ b: [UInt8]) -> [String: (offset: Int, size: Int)] {
        var ch: [String: (offset: Int, size: Int)] = [:]
        var i = 12
        while i + 8 <= b.count {
            let id = String(decoding: b[i..<i + 4], as: UTF8.self)
            let n = Int(LE.u32(b, i + 4))
            if ch[id] == nil { ch[id] = (offset: i + 8, size: n) }
            i += 8 + n + (n & 1)
        }
        return ch
    }

    /// Any PCM (8/16/24/32-bit) or float (32/64-bit) WAV, mixed to mono.
    public static func read(_ data: Data) throws -> WAVAudio {
        let b = [UInt8](data)
        guard b.count >= 12, String(decoding: b[0..<4], as: UTF8.self) == "RIFF",
              String(decoding: b[8..<12], as: UTF8.self) == "WAVE" else { throw WAVError.notWAV }
        let ch = chunks(b)
        guard let fmt = ch["fmt "] else { throw WAVError.noFormat }
        let fo = fmt.offset
        var tag = LE.u16(b, fo)
        let nch = LE.u16(b, fo + 2), sr = Int(LE.u32(b, fo + 4)), bits = LE.u16(b, fo + 14)
        if tag == 0xFFFE { tag = LE.u16(b, fo + 24) }
        let bps = bits >> 3
        guard tag == 1 || tag == 3, bps > 0, nch > 0 else { throw WAVError.unsupported(tag: tag, bits: bits) }
        let isFloat = tag == 3
        let data = ch["data"] ?? (offset: 0, size: 0)
        let o = data.offset, n = data.size
        let frame = bps * nch, nfr = max(0, min(n, b.count - o) / frame)
        func val(_ p: Int) -> Double {
            if isFloat {
                if bps == 4 { return Double(Float(bitPattern: LE.u32(b, p))) }
                let lo = UInt64(LE.u32(b, p)), hi = UInt64(LE.u32(b, p + 4))
                return Double(bitPattern: lo | hi << 32)
            }
            switch bps {
            case 2: return Double(Int16(bitPattern: UInt16(LE.u16(b, p)))) / 32768
            case 3: return Double(Int32(bitPattern: UInt32(b[p]) << 8 | UInt32(b[p + 1]) << 16 | UInt32(b[p + 2]) << 24)) / 2_147_483_648
            case 4: return Double(Int32(bitPattern: LE.u32(b, p))) / 2_147_483_648
            default: return (Double(b[p]) - 128) / 128
            }
        }
        var x = [Double](repeating: 0, count: nfr)
        for f in 0..<nfr {
            let p = o + f * frame
            var acc = 0.0
            for c in 0..<nch { acc += val(p + c * bps) }
            x[f] = nch > 1 ? acc / Double(nch) : acc
        }
        var loop: (Int, Int)?
        if let smpl = ch["smpl"], smpl.offset + 52 <= b.count, LE.u32(b, smpl.offset + 28) != 0 {
            loop = (Int(LE.u32(b, smpl.offset + 44)), Int(LE.u32(b, smpl.offset + 48)))
        }
        return WAVAudio(rate: sr, samples: x, loop: loop)
    }

    /// A 16-bit PCM WAV of interleaved samples.
    public static func write16(_ samples: [Int16], rate: Int, channels: Int = 1) -> Data {
        var b: [UInt8] = []
        func tag(_ s: String) { b.append(contentsOf: Array(s.utf8)) }
        func u32(_ v: Int) { for k in 0..<4 { b.append(UInt8((v >> (8 * k)) & 0xFF)) } }
        func u16(_ v: Int) { b.append(UInt8(v & 0xFF)); b.append(UInt8((v >> 8) & 0xFF)) }
        let dataLen = samples.count * 2
        tag("RIFF"); u32(36 + dataLen); tag("WAVE")
        tag("fmt "); u32(16); u16(1); u16(channels); u32(rate); u32(rate * channels * 2); u16(channels * 2); u16(16)
        tag("data"); u32(dataLen)
        b.reserveCapacity(b.count + dataLen)
        for s in samples { u16(Int(UInt16(bitPattern: s))) }
        return Data(b)
    }
}

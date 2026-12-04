// SPDX-License-Identifier: MPL-2.0
// Ported from charlesvestal/fm1-loom app/samples.c and app/web/samples/loom_samples.js
// (Copyright (C) 2026 Charles Vestal). See docs/PROTOCOL.md.

/// LOOM-8's own SysEx (`F0 7D 46 4C cmd ... F7`), as `app/samples.c` answers it.
public enum LoomSysEx {
    public static let header: [UInt8] = [0x7D, 0x46, 0x4C]

    public enum Command: UInt8, Sendable {
        case info = 1
        case begin = 11, write = 12, end = 13, erase = 14, sampleInfo = 15, header = 16, read = 17
        case ping = 25, profile = 26, bench = 27, sound = 28
        case userPresetPut = 29, userPresetNames = 30, kitPut = 31, userPresetGet = 32, kitGet = 33, kitNames = 34
    }

    /// The firmware's return codes.
    public static func describe(rc: UInt8) -> String {
        switch rc {
        case 1: "a size or offset"
        case 2: "erasing"
        case 3: "writing"
        case 4: "the bank not begun"
        case 5: "the header"
        case 6: "the data's check"
        case 7: "no samples"
        case 8: "a reserved mark"
        default: "code \(rc)"
        }
    }

    public static func frame(_ cmd: Command, _ args: [UInt8] = []) -> [UInt8] {
        [0xF0] + header + [cmd.rawValue] + args + [0xF7]
    }

    /// A reply's command and data (between the command byte and F7), nil when it isn't LOOM-8's.
    public static func reply(_ d: [UInt8]) -> (cmd: UInt8, data: [UInt8])? {
        guard d.count >= 6, d[0] == 0xF0, d[1] == header[0], d[2] == header[1], d[3] == header[2],
              d[d.count - 1] == 0xF7 else { return nil }
        return (d[4], Array(d[5..<(d.count - 1)]))
    }

    /// A number in `groups` of 7 bits, the lowest first (`rp_num`).
    public static func number(_ v: Int, groups: Int) -> [UInt8] {
        (0..<groups).map { UInt8((v >> (7 * $0)) & 0x7F) }
    }

    /// The inverse of `number`.
    public static func readNumber(_ a: [UInt8], at o: Int, groups: Int) -> Int {
        var v = 0
        for k in stride(from: groups - 1, through: 0, by: -1) { v = v << 7 | Int(a[o + k]) }
        return v
    }

    public struct UploadFrame: Equatable, Sendable {
        public var command: Command
        public var args: [UInt8]
        /// Milliseconds to wait for the reply.
        public var timeoutMs: Int
        /// The data offset for a WRITE, the part for a HDR.
        public var position: Int
    }

    /// `loom_samples.frames`: BEGIN, the data pages (256 bytes, from offset 2048), the header parts, END.
    public static func uploadFrames(_ image: [UInt8]) -> [UploadFrame] {
        var out = [UploadFrame(command: .begin, args: [0], timeoutMs: 10000, position: 0)]
        var off = BankLayout.headerSize
        while off < image.count {
            let page = image[off..<min(off + 256, image.count)]
            out.append(UploadFrame(command: .write, args: [0] + number(off, groups: 3) + Pack7.pack(page),
                                   timeoutMs: 5000, position: off))
            off += 256
        }
        let hdr = Array(image.prefix(BankLayout.headerSize))
        for part in 0..<BankLayout.headerParts {
            let lo = part * BankLayout.headerPart, hi = min(lo + BankLayout.headerPart, hdr.count)
            out.append(UploadFrame(command: .header, args: [0, UInt8(part)] + Pack7.pack(hdr[lo..<hi]),
                                   timeoutMs: 3000, position: part))
        }
        out.append(UploadFrame(command: .end, args: [0], timeoutMs: 20000, position: 0))
        return out
    }

    /// SINFO's reply (`SB_SINFO`): the bank's size, use and entries from `from` (at most 12 a reply).
    public struct SampleInfo: Equatable, Sendable {
        public var version: Int
        public var sizeKB: Int
        public var usedKB: Int
        public var count: Int
        public var from: Int
        public var entries: [(name: String, rate: Int, count: Int)]

        public static func == (a: SampleInfo, b: SampleInfo) -> Bool {
            a.version == b.version && a.sizeKB == b.sizeKB && a.usedKB == b.usedKB && a.count == b.count &&
                a.from == b.from && a.entries.elementsEqual(b.entries) { $0 == $1 }
        }

        /// Nil when cut short.
        public init?(_ d: [UInt8]) {
            guard d.count >= 8 else { return nil }
            version = Int(d[0])
            sizeKB = LoomSysEx.readNumber(d, at: 1, groups: 2)
            usedKB = LoomSysEx.readNumber(d, at: 3, groups: 2)
            count = Int(d[5])
            from = Int(d[6])
            let k = Int(d[7])
            var p = 8
            var es: [(name: String, rate: Int, count: Int)] = []
            for _ in 0..<k {
                guard let z = d[p...].firstIndex(of: 0), z + 7 <= d.count else { break }
                let name = String(decoding: d[p..<z], as: UTF8.self)
                es.append((name: name, rate: LoomSysEx.readNumber(d, at: z + 1, groups: 3),
                           count: LoomSysEx.readNumber(d, at: z + 4, groups: 3)))
                p = z + 7
            }
            entries = es
        }
    }
}

/// Reassembles SysEx messages from MIDI bytes that may arrive split across packets (CoreMIDI does this).
public struct SysExAssembler: Sendable {
    private var buf: [UInt8] = []
    private var inSysEx = false
    public var maxLength = 4096

    public init() {}

    /// Feeds bytes; returns the complete messages (F0 ... F7) they finish.
    public mutating func feed<C: Collection>(_ bytes: C) -> [[UInt8]] where C.Element == UInt8 {
        var out: [[UInt8]] = []
        for b in bytes {
            if b == 0xF0 {
                buf = [b]
                inSysEx = true
            } else if inSysEx {
                if b == 0xF7 {
                    buf.append(b)
                    out.append(buf)
                    buf = []
                    inSysEx = false
                } else if b >= 0xF8 {
                    continue                                // (real-time bytes may interleave)
                } else if b & 0x80 != 0 {
                    buf = []                                // (another status: the message is broken off)
                    inSysEx = false
                } else if buf.count < maxLength {
                    buf.append(b)
                }
            }
        }
        return out
    }
}

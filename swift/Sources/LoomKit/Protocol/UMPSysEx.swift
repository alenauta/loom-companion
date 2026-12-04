// SPDX-License-Identifier: MPL-2.0
// SysEx <-> Universal MIDI Packet conversion (UMP type 3, 64-bit data messages, MIDI 1.0 protocol), so CoreMIDI's
// MIDIEventList APIs can carry LOOM-8's SysEx. Pure Swift: tested on any platform.

public enum UMPError: Error, Equatable, CustomStringConvertible {
    case notSysEx
    public var description: String { "not a SysEx message (F0 ... F7)" }
}

public enum UMPSysEx {
    /// The UMP words carrying one SysEx message (F0 ... F7) on `group`.
    public static func words(_ message: [UInt8], group: UInt32 = 0) throws -> [UInt32] {
        guard message.count >= 2, message.first == 0xF0, message.last == 0xF7 else { throw UMPError.notSysEx }
        let payload = Array(message[1..<(message.count - 1)])
        var out: [UInt32] = []
        var i = 0
        repeat {
            let chunk = Array(payload[i..<min(i + 6, payload.count)])
            let first = i == 0, last = i + 6 >= payload.count
            let status: UInt32 = first && last ? 0 : first ? 1 : last ? 3 : 2
            let b = (chunk + [UInt8](repeating: 0, count: 6 - chunk.count)).map { UInt32($0 & 0x7F) }
            let w0: UInt32 = 0x3 << 28 | (group & 0xF) << 24 | status << 20 | UInt32(chunk.count) << 16 | b[0] << 8 | b[1]
            let w1: UInt32 = b[2] << 24 | b[3] << 16 | b[4] << 8 | b[5]
            out.append(w0)
            out.append(w1)
            i += 6
        } while i < payload.count
        return out
    }

    /// Words in a UMP message of type `mt`.
    static func size(_ mt: UInt32) -> Int {
        switch mt {
        case 0x0, 0x1, 0x2, 0x6, 0x7: return 1
        case 0x3, 0x4, 0x8, 0x9, 0xA: return 2
        case 0xB, 0xC: return 3
        default: return 4
        }
    }

    /// The MIDI 1.0 SysEx bytes (F0 data... F7, possibly split across calls) carried by UMP words; other messages
    /// are skipped. Feed the result to a `SysExAssembler`.
    public static func bytes(_ words: [UInt32]) -> [UInt8] {
        var out: [UInt8] = []
        var i = 0
        while i < words.count {
            let w0 = words[i], mt = w0 >> 28
            if mt == 0x3, i + 1 < words.count {
                let w1 = words[i + 1]
                let status = (w0 >> 20) & 0xF, count = Int(min(6, (w0 >> 16) & 0xF))
                let all: [UInt8] = [UInt8((w0 >> 8) & 0x7F), UInt8(w0 & 0x7F), UInt8((w1 >> 24) & 0x7F),
                                    UInt8((w1 >> 16) & 0x7F), UInt8((w1 >> 8) & 0x7F), UInt8(w1 & 0x7F)]
                if status == 0 || status == 1 { out.append(0xF0) }
                out.append(contentsOf: all.prefix(count))
                if status == 0 || status == 3 { out.append(0xF7) }
            }
            i += size(mt)
        }
        return out
    }
}

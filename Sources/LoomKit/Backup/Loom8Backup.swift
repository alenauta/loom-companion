// SPDX-License-Identifier: MPL-2.0
// Ported from charlesvestal/fm1-loom app/web/samples/loom_samples.js (backupBank)
// (Copyright (C) 2026 Charles Vestal).

public enum Loom8BackupError: Error, Equatable, CustomStringConvertible {
    case notLoom8, truncated, damaged

    public var description: String {
        switch self {
        case .notLoom8: "isn't a LOOM-8 backup"
        case .truncated: "is cut short"
        case .damaged: "is damaged"
        }
    }
}

/// A `.loom8` backup file: fm1-base's backup ("LM8B", its records, its CRC), then tagged sections
/// (4-letter tag, u32 length, bytes, u32 CRC-32).
public enum Loom8Backup {
    /// The sections after the fm1-base part, by tag, each checked against its CRC (up to `stopAt`, when given).
    public static func sections(_ buf: [UInt8], stopAt: String? = nil) throws -> [(tag: String, data: [UInt8])] {
        guard buf.count >= 20, String(decoding: buf[0..<4], as: UTF8.self) == "LM8B" else { throw Loom8BackupError.notLoom8 }
        var pos = 16
        var k = LE.u16(buf, 6)
        while k > 0 {
            if pos + 8 > buf.count { throw Loom8BackupError.truncated }
            pos += 8 + LE.u16(buf, pos + 2)
            k -= 1
        }
        pos += 4                                      // (the backup's own CRC)
        var out: [(tag: String, data: [UInt8])] = []
        while pos + 12 <= buf.count {
            let tag = String(decoding: buf[pos..<pos + 4], as: UTF8.self), n = Int(LE.u32(buf, pos + 4))
            if pos + 12 + n > buf.count { throw Loom8BackupError.truncated }
            let data = Array(buf[(pos + 8)..<(pos + 8 + n)])
            if CRC32.checksum(data) != LE.u32(buf, pos + 8 + n) { throw Loom8BackupError.damaged }
            out.append((tag: tag, data: data))
            if tag == stopAt { break }
            pos += 12 + n
        }
        return out
    }

    /// The sample bank image (section `LSMP`), nil when the backup holds none.
    public static func sampleBank(_ buf: [UInt8]) throws -> [UInt8]? {
        try sections(buf, stopAt: "LSMP").first { $0.tag == "LSMP" }?.data
    }
}

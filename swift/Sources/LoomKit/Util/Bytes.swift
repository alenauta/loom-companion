// SPDX-License-Identifier: MPL-2.0
// Ported from charlesvestal/fm1-loom app/web/samples/loom_samples.js (Copyright (C) 2026 Charles Vestal).

/// zlib's CRC-32, as the bank header and `.loom8` sections use it.
public enum CRC32 {
    private static let table: [UInt32] = (0..<256).map { n in
        var c = UInt32(n)
        for _ in 0..<8 { c = (c & 1) != 0 ? 0xEDB8_8320 ^ (c >> 1) : c >> 1 }
        return c
    }

    public static func checksum<C: Collection>(_ bytes: C) -> UInt32 where C.Element == UInt8 {
        var c: UInt32 = 0xFFFF_FFFF
        for b in bytes { c = table[Int((c ^ UInt32(b)) & 0xFF)] ^ (c >> 8) }
        return c ^ 0xFFFF_FFFF
    }
}

/// LOOM-8's 7-bit packing (`samples.c` rp_pack / rp_unpack): groups of up to 7 bytes, each group preceded by a
/// byte holding their 8th bits (bit j = byte j). Not fm1-base companion.js's bit-stream packing.
public enum Pack7 {
    public static func pack<C: Collection>(_ bytes: C) -> [UInt8] where C.Element == UInt8 {
        let b = Array(bytes)
        var out: [UInt8] = []
        out.reserveCapacity(b.count + (b.count + 6) / 7)
        var i = 0
        while i < b.count {
            let g = b[i..<min(i + 7, b.count)]
            var m: UInt8 = 0
            for (j, x) in g.enumerated() { m |= ((x >> 7) & 1) << UInt8(j) }
            out.append(m)
            for x in g { out.append(x & 0x7F) }
            i += 7
        }
        return out
    }

    public static func unpack<C: Collection>(_ packed: C) -> [UInt8] where C.Element == UInt8 {
        let a = Array(packed)
        var out: [UInt8] = []
        out.reserveCapacity(a.count)
        var i = 0
        while i < a.count {
            let m = a[i]
            i += 1
            var j = 0
            while j < 7 && i < a.count {
                out.append(a[i] | (((m >> UInt8(j)) & 1) << 7))
                i += 1
                j += 1
            }
        }
        return out
    }
}

/// Little-endian helpers over byte arrays.
enum LE {
    static func u16(_ b: [UInt8], _ o: Int) -> Int { Int(b[o]) | Int(b[o + 1]) << 8 }
    static func u32(_ b: [UInt8], _ o: Int) -> UInt32 {
        UInt32(b[o]) | UInt32(b[o + 1]) << 8 | UInt32(b[o + 2]) << 16 | UInt32(b[o + 3]) << 24
    }
    static func put16(_ b: inout [UInt8], _ o: Int, _ v: Int) {
        b[o] = UInt8(v & 0xFF)
        b[o + 1] = UInt8((v >> 8) & 0xFF)
    }
    static func put32(_ b: inout [UInt8], _ o: Int, _ v: UInt32) {
        for k in 0..<4 { b[o + k] = UInt8((v >> (8 * UInt32(k))) & 0xFF) }
    }
}

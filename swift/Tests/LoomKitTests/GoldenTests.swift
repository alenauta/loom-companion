// LoomKit against the upstream JavaScript's own outputs (Fixtures/, made by tools/golden/gen.mjs).
import Foundation
import Testing
@testable import LoomKit

let M = Fixtures.manifest

/// Max |a - b| and how many differ, for integer outputs of float paths (libm's sin/cos may differ from V8's by an ulp).
func diff<T: BinaryInteger>(_ a: [T], _ b: [T]) -> (max: Int, count: Int) {
    var mx = 0, n = 0
    for (x, y) in zip(a, b) where x != y {
        mx = max(mx, abs(Int(x) - Int(y)))
        n += 1
    }
    return (mx, n)
}

@Suite struct BytesGolden {
    @Test func pack7() {
        for c in M.pack7 {
            let input = Fixtures.bytes(c.input)
            #expect(Pack7.pack(input) == Fixtures.bytes(c.packed))
            #expect(Pack7.unpack(Fixtures.bytes(c.packed)) == input)
        }
    }

    @Test func crc32() {
        for c in M.crc32 { #expect(CRC32.checksum(Fixtures.bytes(c.input)) == c.crc) }
    }

    @Test func names() {
        for c in M.names {
            #expect(SampleNames.clean(c.input) == c.clean, "\(c.input)")
            #expect(SampleNames.noteFromName(c.input) == c.note, "\(c.input)")
        }
    }

    @Test func evenCuts() {
        for c in M.cuts { #expect(Cuts.even(c.count, n: c.n) == c.even) }
    }
}

@Suite struct CodecGolden {
    @Test func imaEncodeDecode() {
        for c in M.ima {
            let s = Fixtures.int16(c.pcm)
            let e = IMAADPCM.encode(s)
            #expect(e.adpcm == Fixtures.bytes(c.adpcm))
            #expect(e.checkpoints == Fixtures.uint32(c.checkpoints))
            #expect(IMAADPCM.decode(e.adpcm, count: s.count) == Fixtures.int16(c.decoded))
        }
    }

    @Test func resample() {
        for c in M.resample {
            let y = SampleDSP.resample(Fixtures.float32(c.x), from: c.from, to: c.to)
            let want = Fixtures.float64(c.out)
            #expect(y.count == want.count)
            let worst = zip(y, want).map { abs($0 - $1) }.max() ?? 0
            #expect(worst < 1e-12, "\(c.from)->\(c.to): worst \(worst)")
            #expect(SampleDSP.resampledLength(Fixtures.float32(c.x).count, from: c.from, to: c.to) == c.length)
        }
        for c in M.resampledLength { #expect(SampleDSP.resampledLength(c.n, from: c.from, to: c.to) == c.length) }
    }

    @Test func atRate() {
        for c in M.atRate {
            let r = SampleDSP.atRate(Fixtures.float32(c.x), from: c.from, loop: c.loop.map { ($0[0], $0[1]) }, rate: c.rate)
            let want = Fixtures.int16(c.s)
            #expect(r.s.count == want.count)
            let d = diff(r.s, want)
            #expect(d.max <= 1 && d.count <= want.count / 1000, "\(c.from)->\(c.rate): \(d)")
            #expect(r.loop.map { [$0.0, $0.1] } == c.loopOut)
        }
    }

    @Test func readWAV() throws {
        for c in M.wav {
            let w = try WAV.read(Fixtures.data(c.file))
            #expect(w.rate == c.rate)
            #expect(w.samples == Fixtures.float64(c.x))
            #expect(w.loop.map { [$0.0, $0.1] } == c.loop)
        }
    }

    @Test func wavetables() throws {
        for c in M.wavetable {
            let got = try Wavetable.from(wav: Fixtures.data(c.file), frames: c.frames)
            let want = Fixtures.bytes(c.out)
            #expect(got.count == want.count)
            let d = diff(got.map { Int8(bitPattern: $0) }, want.map { Int8(bitPattern: $0) })
            #expect(d.max <= 1, "\(d)")
        }
    }
}

@Suite struct BankGolden {
    @Test func imagesByteForByte() throws {
        for (k, c) in M.bank.enumerated() {
            let img = try Bank.image(c.items.map(Fixtures.sample))
            let want = Fixtures.bytes(c.image)
            #expect(img.count == want.count, "case \(k)")
            #expect(img == want, "case \(k): first difference at \(zip(img, want).enumerated().first { $0.element.0 != $0.element.1 }?.offset ?? -1)")
        }
        #expect(M.bank.contains { $0.padded == true }, "a case pads a sample off an update record's mark")
    }

    @Test func errors() {
        for c in M.bankErrors {
            #expect(throws: BankError.self, "\(c.what)") { try Bank.image(c.items.map(Fixtures.sample)) }
        }
        do {
            _ = try Bank.image(M.bankErrors[0].items.map(Fixtures.sample))
        } catch let BankError.tooLong(s) {
            #expect(s.hasPrefix("too long"))
        } catch { Issue.record("\(error)") }
    }

    @Test func keptRebuildsTheSameImage() throws {
        for c in M.kept {
            let img = Fixtures.bytes(c.image)
            let kept = Bank.samples(in: img)
            #expect(!kept.isEmpty)
            #expect(try Bank.image(kept) == img)
        }
    }

    @Test func uploadFrames() {
        for c in M.frames {
            let frames = LoomSysEx.uploadFrames(Fixtures.bytes(c.image))
            #expect(frames.count == c.count)
            #expect(frames.flatMap { LoomSysEx.frame($0.command, $0.args) } == Fixtures.bytes(c.sysex))
            #expect(frames.map(\.timeoutMs) == c.timeouts)
        }
    }

    /// Header fields but the CRC (float paths: the samples may differ by a rounding, the layout must not).
    func sameLayout(_ a: [UInt8], _ b: [UInt8]) -> Bool {
        guard var ha = Bank.parseHeader(Array(a.prefix(2048))), var hb = Bank.parseHeader(Array(b.prefix(2048))) else { return false }
        ha.crc = 0
        hb.crc = 0
        return ha == hb && a.count == b.count
    }

    @Test func buildPicksTheSameRateAndLayout() throws {
        for c in M.build {
            let items: [BankItem] = c.sources.map {
                .source(SourceSample(name: $0.name, samples: Fixtures.float32($0.x), sourceRate: $0.from,
                                     loop: $0.loop.map { SampleLoop($0[0], $0[1]) }, root: $0.root))
            }
            let (img, rate) = try BankBuilder.build(items)
            #expect(rate == c.rate)
            let want = Fixtures.bytes(c.image)
            #expect(sameLayout(img, want))
            print("build at \(rate) Hz: image byte-identical: \(img == want)")
        }
    }

    @Test func makeRoom() throws {
        let r = M.makeRoom
        let users = Bank.samples(in: Fixtures.bytes(r.users))
        let factory = Bank.samples(in: Fixtures.bytes(r.factory))
        let room = try BankBuilder.makeRoom(users, factory: factory)
        #expect(room?.cap == r.cap)
        #expect(room?.changed == r.changed)
        #expect(room?.need == r.need)
        if let room, let want = r.image {
            let img = try Bank.image(room.items)
            #expect(sameLayout(img, Fixtures.bytes(want)))
            print("makeRoom image byte-identical: \(img == Fixtures.bytes(want))")
        }
    }

    @Test func backupSampleBank() throws {
        #expect(try Loom8Backup.sampleBank(Fixtures.bytes(M.backup.file)) == Fixtures.bytes(M.backup.image))
        #expect(throws: Loom8BackupError.notLoom8) { try Loom8Backup.sampleBank([UInt8](repeating: 0, count: 40)) }
    }
}

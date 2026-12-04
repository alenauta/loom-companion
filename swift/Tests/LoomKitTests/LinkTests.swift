// The link, discovery and SysEx plumbing against a simulated FM-1 (as upstream tests/host/fake_fm1.mjs, and app/samples.c
// for what it keeps: the header's used entries, sectors erased on their first page).
import Foundation
import Testing
@testable import LoomKit

/// A simulated FM-1 running LOOM-8 on one USB MIDI port. Answers arrive on another thread, like CoreMIDI's.
final class FakeFM1: SysExTransport, @unchecked Sendable {
    let lock = NSLock()
    var bank = [UInt8](repeating: 0xFF, count: BankLayout.size)
    var staged = [UInt8](repeating: 0, count: BankLayout.headerSize)
    var open = false
    var handler: (@Sendable ([UInt8]) -> Void)?
    var firmware = "LOOM-8 0.20.1"
    var answersPing = true
    /// Requests (by their order) whose answers get lost.
    var drop: Set<Int> = []
    var rc: [UInt8: UInt8] = [:]
    var n = 0
    var writes = 0

    init(image: [UInt8]? = nil) {
        if let image { bank.replaceSubrange(0..<image.count, with: image) }
    }

    func setReceiver(_ handler: (@Sendable ([UInt8]) -> Void)?) {
        lock.lock()
        self.handler = handler
        lock.unlock()
    }

    func count() -> Int { Bank.parseHeader(Array(bank.prefix(BankLayout.headerSize)))?.count ?? 0 }

    func send(_ msg: [UInt8]) throws {
        lock.lock()
        let k = n
        n += 1
        let answer = self.answer(msg)
        let h = handler
        let lost = drop.contains(k)
        lock.unlock()
        guard let answer, !lost, let h else { return }
        DispatchQueue.global().async { h(answer) }
    }

    private func answer(_ msg: [UInt8]) -> [UInt8]? {
        if msg == FM1Ports.hello {
            var d: [UInt8] = [0xF0]
            d += FM1Ports.screenReader
            d += [1, 1]
            d += Array(firmware.utf8)
            d.append(0)
            d += Array("https://x.example/w.json".utf8)
            d.append(0xF7)
            return d
        }
        guard let r = LoomSysEx.reply(msg) else { return nil }
        let cmd = r.cmd, a = r.data
        func reply(_ d: [UInt8]) -> [UInt8] {
            var out: [UInt8] = [0xF0]
            out += LoomSysEx.header
            out.append(cmd)
            out += d
            out.append(0xF7)
            return out
        }
        /// 0, the offset as it came, then `tail` (READ's and WRITE's replies).
        func echo(_ tail: [UInt8]) -> [UInt8] {
            var d: [UInt8] = [0]
            d.append(contentsOf: a[1..<4])
            d.append(contentsOf: tail)
            return reply(d)
        }
        func off(_ i: Int) -> Int { LoomSysEx.readNumber(a, at: i, groups: 3) }
        switch cmd {
        case 25: return answersPing ? reply([0]) : nil
        case 1: return reply(Array(firmware.utf8) + [0, 0, 0, 0, 0, 0, 0])
        case 15: return reply([2, 72, 1, 0, 0, UInt8(count()), 0, 0])
        case 17:
            let o = off(1), len = LoomSysEx.readNumber(a, at: 4, groups: 2)
            if open { return echo([4]) }
            return echo([0] + Pack7.pack(bank[o..<min(o + len, bank.count)]))
        case 11:
            open = true
            bank.replaceSubrange(0..<0x1000, with: [UInt8](repeating: 0xFF, count: 0x1000))
            return reply([0, rc[11] ?? 0])
        case 12:
            let o = off(1), d = Pack7.unpack(a[4...])
            if !open { return echo([4]) }
            if o & 0xFFF == 0 { bank.replaceSubrange(o..<(o + 0x1000), with: [UInt8](repeating: 0xFF, count: 0x1000)) }
            bank.replaceSubrange(o..<(o + d.count), with: d)
            writes += 1
            return echo([rc[12] ?? 0])
        case 16:
            let part = Int(a[1]), d = Pack7.unpack(a[2...]).prefix(BankLayout.headerPart)
            if part == 0 { staged = [UInt8](repeating: 0, count: BankLayout.headerSize) }
            staged.replaceSubrange((part * 320)..<(part * 320 + d.count), with: d)
            return reply([0, a[1], 0])
        case 13:
            guard let h = Bank.parseHeader(staged),
                  CRC32.checksum(bank[2048..<(2048 + h.dataLength)]) == h.crc else { open = false; return reply([0, 6]) }
            let used = BankLayout.firstEntry + h.count * BankLayout.entrySize
            bank.replaceSubrange(0..<used, with: staged[0..<used])
            open = false
            return reply([0, rc[13] ?? 0])
        case 14:
            bank = [UInt8](repeating: 0xFF, count: BankLayout.size)
            return reply([0, 0])
        default: return nil
        }
    }
}

struct FakePair: MIDIPortPair, @unchecked Sendable {
    var name: String
    var transport: SysExTransport
    func open() throws -> SysExTransport { transport }
}

/// A loopback (a DAW's MIDI through): sends everything back as it came.
final class Loopback: SysExTransport, @unchecked Sendable {
    var handler: (@Sendable ([UInt8]) -> Void)?
    func setReceiver(_ handler: (@Sendable ([UInt8]) -> Void)?) { self.handler = handler }
    func send(_ msg: [UInt8]) throws { let h = handler; DispatchQueue.global().async { h?(msg) } }
}

func sameKeptBank(_ a: [UInt8], _ b: [UInt8]) -> Bool {
    let used = BankLayout.firstEntry + Int(b[6]) * BankLayout.entrySize
    return a.count == b.count && a.prefix(used) == b.prefix(used) && a[2048...] == b[2048...]
}

@Suite struct LinkTests {
    let image = Fixtures.bytes(M.bank[1].image)

    @Test func emptyBankReadsAsNil() async throws {
        let link = LoomLink(transport: FakeFM1())
        let back = try await link.readBank()
        #expect(back == nil)
    }

    @Test func readBack() async throws {
        let link = LoomLink(transport: FakeFM1(image: image))
        let back = try await link.readBank()
        let got = try #require(back)
        #expect(sameKeptBank(got, image))
        #expect(Bank.samples(in: got).map(\.name) == Bank.samples(in: image).map(\.name))
    }

    @Test func sendThenReadBack() async throws {
        let fake = FakeFM1()
        let link = LoomLink(transport: fake)
        let big = Fixtures.bytes(M.bank[0].image)
        try await link.sendBank(big)
        let back = try await link.readBank()
        let got = try #require(back)
        #expect(sameKeptBank(got, big))
        #expect(fake.writes == (big.count - 2048 + 255) / 256)
    }

    @Test func lostWriteAnswersAreRetried() async throws {
        let fake = FakeFM1()
        fake.drop = [3, 4]                                  // (two WRITEs' answers: BEGIN is request 0)
        let link = LoomLink(transport: fake)
        try await link.sendBank(image)
        let back = try await link.readBank()
        let got = try #require(back)
        #expect(sameKeptBank(got, image))
    }

    @Test func refusalIsReported() async throws {
        let fake = FakeFM1()
        fake.rc[12] = 3
        let link = LoomLink(transport: fake)
        await #expect(throws: LoomLinkError.refused("The FM-1 didn't take the samples (writing at 2048).")) {
            try await link.sendBank(image)
        }
    }

    @Test func silenceTimesOut() async throws {
        let fake = FakeFM1()
        fake.answersPing = false
        let link = LoomLink(transport: fake)
        await #expect(throws: LoomLinkError.timeout) { try await link.ping(timeoutMs: 50) }
    }
}

@Suite struct DiscoveryTests {
    @Test func findsLoomPastALoopbackAndBluetooth() async throws {
        let fake = FakeFM1()
        let res = await Discovery.findLoom([
            FakePair(name: "IAC Driver Bus 1", transport: Loopback()),
            FakePair(name: "LOOM-8 FM-1 Bluetooth", transport: FakeFM1()),
            FakePair(name: "LOOM-8 FM-1", transport: fake),
        ], intervalMs: 50, pingMs: 200)
        #expect(res.link != nil)
        #expect(res.firmware == "LOOM-8 0.20.1")
        #expect(res.problem == nil)
    }

    @Test func otherFirmwareAndSilentFM1() async throws {
        let x0x = FakeFM1()
        x0x.firmware = "X0X 1.2"
        let res = await Discovery.findLoom([
            FakePair(name: "X0X FM-1", transport: x0x),
            FakePair(name: "FM-1", transport: Loopback()),
        ], intervalMs: 30)
        #expect(res.link == nil)
        #expect(res.others == ["X0X 1.2"])
        #expect(res.silentFM1)
    }

    @Test func helloAnswers() {
        #expect(FM1Ports.helloAnswer(FM1Ports.hello) == nil)        // (a loopback's echo: no name)
        let a = FM1Ports.helloAnswer([0xF0, 0x7D, 0x53, 0x52, 1, 1] + Array("LOOM-8 0.20\0https://a.b/c.json".utf8) + [0xF7])
        #expect(a?.name == "LOOM-8 0.20")
        #expect(a?.words == "https://a.b/c.json")
        #expect(FM1Ports.isLoom("LOOM-8 0.20") && FM1Ports.isLoom("LOOM-8") && !FM1Ports.isLoom("LOOM-80"))
        #expect(FM1Ports.outputFor(input: "FM-1 2", outputs: ["IAC", "FM-1"]) == 1)
    }
}

@Suite struct PlumbingTests {
    @Test func assemblerJoinsSplitMessages() {
        var a = SysExAssembler()
        let r1 = a.feed([0x90, 60, 100, 0xF0, 0x7D])
        let r2 = a.feed([0x46, 0xF8, 0x4C, 25])                     // (a clock byte in the middle)
        let r3 = a.feed([0xF7, 0xF0, 1, 0xF7])
        #expect(r1.isEmpty)
        #expect(r2.isEmpty)
        #expect(r3 == [[0xF0, 0x7D, 0x46, 0x4C, 25, 0xF7], [0xF0, 1, 0xF7]])
    }

    @Test func umpRoundTrip() throws {
        for n in [0, 1, 5, 6, 7, 12, 13, 300] {
            let msg: [UInt8] = [0xF0] + (0..<n).map { UInt8($0 % 128) } + [0xF7]
            let words = try UMPSysEx.words(msg)
            #expect(words.count == 2 * max(1, (n + 5) / 6))
            var a = SysExAssembler()
            let got = a.feed(UMPSysEx.bytes(words))
            #expect(got == [msg])
        }
    }

    @Test func numbers() {
        #expect(LoomSysEx.number(0x1B000 + 2048, groups: 3) == [0, 0x70, 0x06])
        #expect(LoomSysEx.readNumber(LoomSysEx.number(123_456, groups: 3), at: 0, groups: 3) == 123_456)
    }
}

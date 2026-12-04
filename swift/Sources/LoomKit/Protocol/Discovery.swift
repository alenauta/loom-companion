// SPDX-License-Identifier: MPL-2.0
// Ported from fm1-base web/fm1ports.js (Copyright (C) 2026 Charles Vestal, Chris Farrell) and
// charlesvestal/fm1-loom app/web/samples/loom_samples.js seekLink (Copyright (C) 2026 Charles Vestal).
import Foundation

/// Finding FM-1s: the screen reader's HELLO, which every fm1-base firmware answers with its name and version.
public enum FM1Ports {
    public static let screenReader: [UInt8] = [0x7D, 0x53, 0x52]
    public static let helloCommand: UInt8 = 1
    public static let helloVersion: UInt8 = 1
    public static let askTries = 3
    /// Port names asked without being picked (any case, part of the name).
    public static let usualNames = ["fm-1", "fm1", "felucca", "ota", "composite", "sinco", "usb-midi", "optimist",
                                    "sloop", "melodee", "loom-8", "loom8"]

    public static var hello: [UInt8] { [0xF0] + screenReader + [helloCommand, helloVersion, 0xF7] }

    public static func isUsualName(_ name: String) -> Bool {
        let n = name.lowercased()
        return usualNames.contains { n.contains($0) }
    }

    /// Never a Bluetooth MIDI port: an FM-1 answers nothing over it, and the samples go over USB.
    public static func isBluetooth(_ name: String) -> Bool { name.range(of: "bluetooth", options: .caseInsensitive) != nil }

    public static func isLoom(_ firmware: String) -> Bool {
        firmware.range(of: "^LOOM-8(\\s|$)", options: .regularExpression) != nil
    }

    /// A HELLO answer's firmware name and words link; nil when it isn't one (a loopback echoes the HELLO, nameless).
    public static func helloAnswer(_ d: [UInt8]) -> (name: String, words: String)? {
        guard d.count >= 7, d[0] == 0xF0, Array(d[1...3]) == screenReader, d[4] == helloCommand,
              d[d.count - 1] == 0xF7 else { return nil }
        let text = String(decoding: d[6..<(d.count - 1)].filter { $0 < 128 }, as: UTF8.self)
        let parts = text.split(separator: "\0", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
        let name = parts.first ?? "", words = parts.count > 1 ? parts[1] : ""
        if name.isEmpty { return nil }
        let ok = words.range(of: "^https://[^\\s\"']+\\.json$", options: .regularExpression) != nil
        return (name, ok ? words : "")
    }

    /// An input's output among `outputs` (by name): the same name; else the only one with that name but for a
    /// number at the end; else the only output there is.
    public static func outputFor(input: String, outputs: [String]) -> Int? {
        func bare(_ s: String) -> String { s.replacingOccurrences(of: "\\s+\\d+$", with: "", options: .regularExpression) }
        if let i = outputs.firstIndex(of: input) { return i }
        let same = outputs.indices.filter { bare(outputs[$0]) == bare(input) }
        if same.count == 1 { return same[0] }
        return outputs.count == 1 ? 0 : nil
    }
}

/// A MIDI input/output pair that may be an FM-1.
public protocol MIDIPortPair: Sendable {
    var name: String { get }
    /// A SysEx pipe to it (opened by the caller's MIDI layer).
    func open() throws -> SysExTransport
}

public struct DiscoveryResult: Sendable {
    /// A LOOM-8 that answered PING, ready for the sample bank's commands.
    public var link: LoomLink?
    /// Its HELLO answer, e.g. "LOOM-8 0.20.1".
    public var firmware: String?
    /// A LOOM-8 that answered HELLO but not PING (too old, or busy).
    public var unresponsiveLoom: String?
    /// Other fm1-base firmwares found ("X0X 1.2").
    public var others: [String]
    /// A port with an FM-1's usual name that answered nothing (update mode, M-VAVE's firmware, or held elsewhere).
    public var silentFM1: Bool

    /// What to tell the user when no LOOM-8 was found to talk to.
    public var problem: String? {
        if link != nil { return nil }
        if let l = unresponsiveLoom { return "\(l) didn't answer. Update LOOM-8 on the install page, then connect again." }
        if let o = others.first { return "The FM-1 is running \(o), not LOOM-8. Install LOOM-8 on the install page, then connect again." }
        if silentFM1 {
            return "An FM-1 is connected, but LOOM-8 didn't answer. Close other apps that use its MIDI port. If the FM-1 is in update mode, turn it off and on again. If it runs M-VAVE's firmware, install LOOM-8 on the install page."
        }
        return "No FM-1 running LOOM-8 found. Connect it by USB, and close other apps that use its MIDI port."
    }
}

public enum Discovery {
    /// Asks every non-Bluetooth pair HELLO (up to 3 times, `intervalMs` apart) and links to the first LOOM-8 that
    /// answers PING within `pingMs`.
    public static func findLoom(_ pairs: [MIDIPortPair], intervalMs: Int = 500, pingMs: Int = 1000) async -> DiscoveryResult {
        final class Answers: @unchecked Sendable {
            let lock = NSLock()
            var got: [Int: String] = [:]
            func set(_ i: Int, _ name: String) { lock.lock(); if got[i] == nil { got[i] = name }; lock.unlock() }
            func snapshot() -> [Int: String] { lock.lock(); defer { lock.unlock() }; return got }
        }
        let ps = pairs.filter { !FM1Ports.isBluetooth($0.name) }
        let answers = Answers()
        var transports: [Int: SysExTransport] = [:]
        for (i, p) in ps.enumerated() {
            guard let t = try? p.open() else { continue }    // (taken: it answers nothing)
            t.setReceiver { msg in if let h = FM1Ports.helloAnswer(msg) { answers.set(i, h.name) } }
            transports[i] = t
        }
        for _ in 0..<FM1Ports.askTries {
            let got = answers.snapshot()
            if got.count >= transports.count { break }
            for (i, t) in transports where got[i] == nil { try? t.send(FM1Ports.hello) }
            try? await Task.sleep(nanoseconds: UInt64(intervalMs) * 1_000_000)
        }
        for t in transports.values { t.setReceiver(nil) }
        let got = answers.snapshot()
        var res = DiscoveryResult(link: nil, firmware: nil, unresponsiveLoom: nil,
                                  others: got.sorted { $0.key < $1.key }.map(\.value).filter { !FM1Ports.isLoom($0) },
                                  silentFM1: false)
        for (i, fw) in got.sorted(by: { $0.key < $1.key }) where FM1Ports.isLoom(fw) {
            guard let t = transports[i] else { continue }
            let link = LoomLink(transport: t)
            do {
                try await link.ping(timeoutMs: pingMs)
                res.link = link
                res.firmware = fw
                return res
            } catch {
                link.close()
                res.unresponsiveLoom = res.unresponsiveLoom ?? fw
            }
        }
        res.silentFM1 = ps.indices.contains { i in FM1Ports.isUsualName(ps[i].name) && got[i] == nil }
        return res
    }
}

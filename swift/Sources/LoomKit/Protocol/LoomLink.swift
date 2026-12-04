// SPDX-License-Identifier: MPL-2.0
// Ported from charlesvestal/fm1-loom app/web/samples/loom_samples.js (Link, readBytes, readBank, sendBank)
// (Copyright (C) 2026 Charles Vestal).
import Foundation

/// A bidirectional SysEx pipe to one device (a CoreMIDI source/destination pair, or a test double).
public protocol SysExTransport: AnyObject, Sendable {
    /// Sends one complete SysEx message (F0 ... F7).
    func send(_ message: [UInt8]) throws
    /// Sets the handler called with every complete SysEx message received (any thread), or nil to stop.
    func setReceiver(_ handler: (@Sendable ([UInt8]) -> Void)?)
}

public enum LoomLinkError: Error, Equatable, CustomStringConvertible {
    case timeout
    case busy
    case tooOld
    case damaged
    case readFailed(String)
    case refused(String)

    public var description: String {
        switch self {
        case .timeout: "The FM-1 stopped answering."
        case .busy: "Another request to the FM-1 is still waiting for its answer."
        case .tooOld: "This LOOM-8 is too old for this app. Update it from the install page, then connect again."
        case .damaged: "The samples from the FM-1 arrived damaged. Check the cable and try again."
        case let .readFailed(s), let .refused(s): s
        }
    }
}

/// LOOM-8's request/reply link: one request at a time, each answered with the same command.
public final class LoomLink: @unchecked Sendable {
    public let transport: SysExTransport
    private let lock = NSLock()
    private var waiter: (cmd: UInt8, id: UInt64, cont: CheckedContinuation<[UInt8], Error>)?
    private var nextID: UInt64 = 0

    public init(transport: SysExTransport) {
        self.transport = transport
        transport.setReceiver { [weak self] msg in self?.receive(msg) }
    }

    public func close() { transport.setReceiver(nil) }

    private func receive(_ msg: [UInt8]) {
        guard let r = LoomSysEx.reply(msg) else { return }
        let cmd = r.cmd, data = r.data
        lock.lock()
        guard let w = waiter, w.cmd == cmd else {
            lock.unlock()
            return
        }
        waiter = nil
        lock.unlock()
        w.cont.resume(returning: data)
    }

    private func take(_ id: UInt64) -> CheckedContinuation<[UInt8], Error>? {
        lock.lock()
        defer { lock.unlock() }
        guard let w = waiter, w.id == id else { return nil }
        waiter = nil
        return w.cont
    }

    /// One request: its reply's data, or `.timeout`.
    public func request(_ cmd: LoomSysEx.Command, _ args: [UInt8] = [], timeoutMs: Int = 3000) async throws -> [UInt8] {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<[UInt8], Error>) in
            lock.lock()
            if waiter != nil {
                lock.unlock()
                cont.resume(throwing: LoomLinkError.busy)
                return
            }
            nextID += 1
            let id = nextID
            waiter = (cmd.rawValue, id, cont)
            lock.unlock()
            do {
                try transport.send(LoomSysEx.frame(cmd, args))
            } catch {
                take(id)?.resume(throwing: error)
                return
            }
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(timeoutMs) * 1_000_000)
                self?.take(id)?.resume(throwing: LoomLinkError.timeout)
            }
        }
    }

    /// A request tried again when its answer doesn't come, up to `tries` times in all.
    public func retry(_ cmd: LoomSysEx.Command, _ args: [UInt8] = [], timeoutMs: Int = 3000, tries: Int = 3) async throws -> [UInt8] {
        var k = 1
        while true {
            do { return try await request(cmd, args, timeoutMs: timeoutMs) } catch LoomLinkError.timeout where k < tries {
                k += 1
            }
        }
    }

    // MARK: the sample bank

    public func ping(timeoutMs: Int = 1000) async throws {
        _ = try await retry(.ping, timeoutMs: timeoutMs)
    }

    /// The firmware's name and version, e.g. "LOOM-8 0.20.1".
    public func firmwareName() async throws -> String {
        let d = try await retry(.info)
        return String(decoding: d.prefix { $0 != 0 }, as: UTF8.self)
    }

    public func sampleInfo(from: Int = 0) async throws -> LoomSysEx.SampleInfo {
        let d = try await request(.sampleInfo, [UInt8(from)])
        guard let info = LoomSysEx.SampleInfo(d) else { throw LoomLinkError.damaged }
        return info
    }

    /// SMP_READ, 224 bytes a request.
    public func readBytes(offset off: Int, count n: Int, progress: (@Sendable (Double) -> Void)? = nil) async throws -> [UInt8] {
        var out = [UInt8](repeating: 0, count: n)
        var at = 0
        while at < n {
            let want = min(BankLayout.readMax, n - at), adr = off + at
            let r = try await retry(.read, [0] + LoomSysEx.number(adr, groups: 3) + LoomSysEx.number(want, groups: 2))
            guard r.count >= 5 else { throw LoomLinkError.damaged }
            if r[4] != 0 {
                throw LoomLinkError.readFailed(r[4] == 4 ? "The FM-1 is in the middle of writing its samples."
                                                         : "The FM-1 couldn't read its samples.")
            }
            let b = Pack7.unpack(r[5...])
            if b.count < want { throw LoomLinkError.damaged }
            out.replaceSubrange(at..<(at + want), with: b.prefix(want))
            at += want
            progress?(Double(at) / Double(n))
        }
        return out
    }

    /// The bank's image as the FM-1 holds it (header + data), or nil when it says it holds none. Anything that
    /// can't be read throws: it must never look empty, or the next write would replace it.
    public func readBank(progress: (@Sendable (Double) -> Void)? = nil) async throws -> [UInt8]? {
        let info = try await request(.sampleInfo, [0])
        if info.first != 2 { throw LoomLinkError.tooOld }
        guard info.count > 5 else { throw LoomLinkError.damaged }
        if info[5] == 0 { return nil }
        let hdr = try await readBytes(offset: 0, count: BankLayout.headerUsed)
        guard let h = Bank.parseHeader(hdr), h.count > 0 else {
            throw LoomLinkError.readFailed("Can't read the list of samples on the FM-1. Try again.")
        }
        if h.count != Int(info[5]) || h.dataLength > min(h.size, BankLayout.oldSizeMax) - BankLayout.headerSize {
            throw LoomLinkError.damaged
        }
        let data = try await readBytes(offset: BankLayout.headerSize, count: h.dataLength, progress: progress)
        if CRC32.checksum(data) != h.crc { throw LoomLinkError.damaged }
        var img = [UInt8](repeating: 0, count: BankLayout.headerSize + h.dataLength)
        img.replaceSubrange(0..<hdr.count, with: hdr)
        img.replaceSubrange(BankLayout.headerSize..<img.count, with: data)
        return img
    }

    /// Writes a whole bank image (nil: erases the bank). The FM-1 goes silent while it writes.
    public func sendBank(_ img: [UInt8]?, progress: (@Sendable (Double) -> Void)? = nil) async throws {
        guard let img else {
            let r = try await request(.erase, [0], timeoutMs: 60000)
            if r.count > 1, r[1] != 0 {
                throw LoomLinkError.refused("The FM-1 couldn't erase its samples (\(LoomSysEx.describe(rc: r[1]))).")
            }
            return
        }
        let total = img.count - BankLayout.headerSize
        for f in LoomSysEx.uploadFrames(img) {
            var r: [UInt8] = []
            var k = 1
            while true {                                   // a write again when its answer is lost (the same bytes)
                do {
                    r = try await request(f.command, f.args, timeoutMs: f.timeoutMs)
                    break
                } catch LoomLinkError.timeout where f.command == .write && k < 4 {
                    k += 1
                }
            }
            let rc = r.last ?? 99
            if rc != 0 {
                let at = f.command == .write ? " at \(f.position)" : ""
                throw LoomLinkError.refused("The FM-1 didn't take the samples (\(LoomSysEx.describe(rc: rc))\(at)).")
            }
            if f.command == .write {
                progress?(Double(min(f.position + 256, img.count) - BankLayout.headerSize) / Double(total))
            }
        }
    }
}

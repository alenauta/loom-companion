// SPDX-License-Identifier: MPL-2.0
// CoreMIDI transport for LoomKit: USB MIDI ports as SysEx pipes, over Universal MIDI Packets (MIDI 1.0 protocol).
#if canImport(CoreMIDI)
import CoreMIDI
import Foundation
import LoomKit

public enum CoreMIDIError: Error, CustomStringConvertible {
    case status(String, OSStatus)
    case listFull

    public var description: String {
        switch self {
        case let .status(what, s): return "\(what) failed (OSStatus \(s))"
        case .listFull: return "the MIDI event list is full"
        }
    }
}

@inline(__always) func check(_ s: OSStatus, _ what: String) throws {
    if s != noErr { throw CoreMIDIError.status(what, s) }
}

/// One MIDI client for the app.
public final class MIDIHub: @unchecked Sendable {
    public let client: MIDIClientRef
    let outPort: MIDIPortRef

    public init(name: String = "LoomCompanion") throws {
        var c = MIDIClientRef()
        try check(MIDIClientCreateWithBlock(name as CFString, &c, nil), "MIDIClientCreate")
        client = c
        var p = MIDIPortRef()
        try check(MIDIOutputPortCreate(c, "\(name) out" as CFString, &p), "MIDIOutputPortCreate")
        outPort = p
    }

    deinit { MIDIClientDispose(client) }

    static func name(_ obj: MIDIObjectRef) -> String {
        var s: Unmanaged<CFString>?
        if MIDIObjectGetStringProperty(obj, kMIDIPropertyDisplayName, &s) == noErr, let v = s?.takeRetainedValue() {
            return v as String
        }
        if MIDIObjectGetStringProperty(obj, kMIDIPropertyName, &s) == noErr, let v = s?.takeRetainedValue() {
            return v as String
        }
        return "?"
    }

    static func entity(_ e: MIDIEndpointRef) -> MIDIEntityRef? {
        var ent = MIDIEntityRef()
        return MIDIEndpointGetEntity(e, &ent) == noErr && ent != 0 ? ent : nil
    }

    /// Every source paired with a destination: the same entity (one USB device's port), else by name.
    public func pairs() -> [CoreMIDIPair] {
        let sources = (0..<MIDIGetNumberOfSources()).map { MIDIGetSource($0) }
        let dests = (0..<MIDIGetNumberOfDestinations()).map { MIDIGetDestination($0) }
        let destNames = dests.map { Self.name($0) }
        return sources.compactMap { src -> CoreMIDIPair? in
            let n = Self.name(src)
            if let ent = Self.entity(src), let d = dests.first(where: { Self.entity($0) == ent }) {
                return CoreMIDIPair(hub: self, source: src, destination: d, name: n)
            }
            guard let i = FM1Ports.outputFor(input: n, outputs: destNames) else { return nil }
            return CoreMIDIPair(hub: self, source: src, destination: dests[i], name: n)
        }
    }
}

public struct CoreMIDIPair: MIDIPortPair, @unchecked Sendable {
    let hub: MIDIHub
    public let source: MIDIEndpointRef
    public let destination: MIDIEndpointRef
    public let name: String

    public func open() throws -> SysExTransport {
        try CoreMIDITransport(hub: hub, source: source, destination: destination, name: name)
    }
}

/// A SysEx pipe over one source/destination pair.
public final class CoreMIDITransport: SysExTransport, @unchecked Sendable {
    let hub: MIDIHub
    let destination: MIDIEndpointRef
    private var inPort = MIDIPortRef()
    private let lock = NSLock()
    private var handler: (@Sendable ([UInt8]) -> Void)?
    private var assembler = SysExAssembler()

    init(hub: MIDIHub, source: MIDIEndpointRef, destination: MIDIEndpointRef, name: String) throws {
        self.hub = hub
        self.destination = destination
        var p = MIDIPortRef()
        let status = MIDIInputPortCreateWithProtocol(hub.client, "in \(name)" as CFString, ._1_0, &p) { [weak self] list, _ in
            self?.receive(list)
        }
        try check(status, "MIDIInputPortCreate")
        inPort = p
        try check(MIDIPortConnectSource(p, source, nil), "MIDIPortConnectSource")
    }

    deinit { MIDIPortDispose(inPort) }

    private func receive(_ list: UnsafePointer<MIDIEventList>) {
        var words: [UInt32] = []
        for packet in list.unsafeSequence() {
            let n = Int(packet.pointee.wordCount)
            withUnsafeBytes(of: packet.pointee.words) { raw in
                words.append(contentsOf: raw.bindMemory(to: UInt32.self).prefix(n))
            }
        }
        let bytes = UMPSysEx.bytes(words)
        lock.lock()
        let msgs = assembler.feed(bytes)
        let h = handler
        lock.unlock()
        if let h { for m in msgs { h(m) } }
    }

    public func setReceiver(_ handler: (@Sendable ([UInt8]) -> Void)?) {
        lock.lock()
        self.handler = handler
        lock.unlock()
    }

    public func send(_ message: [UInt8]) throws {
        let words = try UMPSysEx.words(message)
        let size = 1024 + words.count * 8
        let raw = UnsafeMutableRawPointer.allocate(byteCount: size, alignment: 8)
        defer { raw.deallocate() }
        let list = raw.bindMemory(to: MIDIEventList.self, capacity: 1)
        var packet: UnsafeMutablePointer<MIDIEventPacket>? = MIDIEventListInit(list, ._1_0)
        var i = 0
        while i < words.count {
            let n = min(64, words.count - i)                // (a packet holds at most 64 words)
            guard let current = packet else { throw CoreMIDIError.listFull }
            packet = words[i..<(i + n)].withUnsafeBufferPointer { buf -> UnsafeMutablePointer<MIDIEventPacket>? in
                MIDIEventListAdd(list, size, current, 0, n, buf.baseAddress!)
            }
            i += n
        }
        if packet == nil { throw CoreMIDIError.listFull }
        try check(MIDISendEventList(hub.outPort, destination, list), "MIDISendEventList")
    }
}
#endif

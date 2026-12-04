// SPDX-License-Identifier: MPL-2.0
// loomctl: LoomKit from a Mac terminal. Read-only by default; `push` writes the FM-1's sample bank only with --yes
// and after saving what was there.
import Foundation
import LoomKit
#if canImport(CoreMIDI)
import LoomMIDI
#endif

let usage = """
usage: loomctl <command>
  ports                         list MIDI source/destination pairs
  find                          look for an FM-1 running LOOM-8 (HELLO, then PING)
  info                          firmware name and the bank's entries (SINFO)
  pull <bank.bin>               read the whole sample bank into a file
  list <bank.bin|backup.loom8>  the samples in a bank image or backup
  export <bank.bin> <dir>       every sample of a bank image as a 16-bit WAV
  build <bank.bin> <file.wav>...   build a bank image from WAVs (the highest rate that fits)
  push <bank.bin> --yes         write a bank image to the FM-1 (saves the current bank to bank-before-*.bin first)
"""

func fail(_ s: String) -> Never {
    FileHandle.standardError.write(Data((s + "\n").utf8))
    exit(1)
}

func readBytes(_ path: String) -> [UInt8] {
    guard let d = FileManager.default.contents(atPath: path) else { fail("can't read \(path)") }
    return [UInt8](d)
}

func bankImage(_ path: String) -> [UInt8] {
    let b = readBytes(path)
    if b.starts(with: Array("LM8B".utf8)) {
        do {
            guard let img = try Loom8Backup.sampleBank(b) else { fail("\(path) holds no samples") }
            return img
        } catch { fail("\(path) \(error)") }
    }
    return b
}

func describe(_ img: [UInt8]) {
    guard let h = Bank.parseHeader(Array(img.prefix(BankLayout.headerSize))) else { fail("not a sample bank") }
    print("bank v\(h.version): \(h.count) entries, \(h.dataLength) of \(BankLayout.maxData) data bytes (\(h.dataLength * 100 / BankLayout.maxData) %)")
    for (i, s) in Bank.samples(in: img).enumerated() {
        let kind = s.isWavetable ? "wavetable" : s.isFactory ? "factory" : "user"
        let secs = s.isWavetable ? "" : String(format: " %.2fs", Double(s.count) / Double(s.rate))
        let loop = s.loop.map { " loop \($0.start)-\($0.end)" } ?? ""
        let cuts = s.cuts.map { " \($0.count) slices" } ?? ""
        print(String(format: "%2d ", i) + "\(s.name.padding(toLength: 12, withPad: " ", startingAt: 0)) \(kind.padding(toLength: 9, withPad: " ", startingAt: 0)) \(s.rate) Hz \(s.count) smp\(secs) root \(SampleNames.noteName(s.root))\(loop)\(cuts)")
    }
}

let args = Array(CommandLine.arguments.dropFirst())
guard let cmd = args.first else { fail(usage) }

switch cmd {
case "list":
    guard args.count == 2 else { fail(usage) }
    describe(bankImage(args[1]))

case "export":
    guard args.count == 3 else { fail(usage) }
    let img = bankImage(args[1])
    try? FileManager.default.createDirectory(atPath: args[2], withIntermediateDirectories: true)
    for (i, s) in Bank.samples(in: img).enumerated() where !s.isWavetable {
        let path = "\(args[2])/\(String(format: "%02d", i))-\(s.name).wav"
        FileManager.default.createFile(atPath: path, contents: WAV.write16(s.pcm, rate: s.rate))
        print(path)
    }

case "build":
    guard args.count >= 3 else { fail(usage) }
    let items: [BankItem] = args[2...].map { path in
        do {
            let w = try WAV.read(Data(readBytes(path)))
            let name = URL(fileURLWithPath: path).deletingPathExtension().lastPathComponent
            return .source(SourceSample(name: name, samples: w.samples, sourceRate: w.rate,
                                        loop: w.loop.map { SampleLoop($0.0, $0.1) },
                                        root: SampleNames.noteFromName(name)))
        } catch { fail("\(path): \(error)") }
    }
    do {
        let (img, rate) = try BankBuilder.build(items)
        FileManager.default.createFile(atPath: args[1], contents: Data(img))
        print("built at \(rate) Hz")
        describe(img)
    } catch { fail("\(error)") }

#if canImport(CoreMIDI)
case "ports":
    let hub = try MIDIHub()
    for p in hub.pairs() {
        let tag = FM1Ports.isBluetooth(p.name) ? " (Bluetooth: skipped)" : FM1Ports.isUsualName(p.name) ? " (FM-1 name)" : ""
        print("\(p.name)\(tag)")
    }

case "find", "info", "pull", "push":
    let hub = try MIDIHub()
    let res = await Discovery.findLoom(hub.pairs())
    guard let link = res.link else { fail(res.problem ?? "not found") }
    print("found \(res.firmware ?? "LOOM-8")")
    do {
        switch cmd {
        case "info":
            print("firmware: \(try await link.firmwareName())")
            var from = 0
            while true {
                let info = try await link.sampleInfo(from: from)
                if from == 0 { print("bank \(info.sizeKB) KB, \(info.usedKB) KB used, \(info.count) entries") }
                for (k, e) in info.entries.enumerated() { print("\(from + k): \(e.name) \(e.rate) Hz \(e.count) smp") }
                from += info.entries.count
                if info.entries.isEmpty || from >= info.count { break }
            }
        case "pull":
            guard args.count == 2 else { fail(usage) }
            guard let img = try await link.readBank(progress: { p in
                FileHandle.standardError.write(Data(String(format: "\rreading %3.0f %%", p * 100).utf8))
            }) else { fail("the FM-1 holds no samples") }
            FileHandle.standardError.write(Data("\n".utf8))
            FileManager.default.createFile(atPath: args[1], contents: Data(img))
            describe(img)
        case "push":
            guard args.count == 3, args[2] == "--yes" else { fail("push rewrites the FM-1's whole sample bank: add --yes") }
            let img = readBytes(args[1])
            guard Bank.parseHeader(Array(img.prefix(BankLayout.headerSize))) != nil else { fail("\(args[1]) isn't a bank image") }
            if let before = try await link.readBank() {
                let path = "bank-before-\(Int(Date().timeIntervalSince1970)).bin"
                FileManager.default.createFile(atPath: path, contents: Data(before))
                print("saved the current bank to \(path)")
            }
            try await link.sendBank(img, progress: { p in
                FileHandle.standardError.write(Data(String(format: "\rwriting %3.0f %%", p * 100).utf8))
            })
            FileHandle.standardError.write(Data("\n".utf8))
            // (The FM-1 keeps only the header's used entries: the rest of its sector reads back erased.)
            let used = BankLayout.firstEntry + Int(img[6]) * BankLayout.entrySize
            guard let back = try await link.readBank(), back.count == img.count,
                  back.prefix(used) == img.prefix(used), back[BankLayout.headerSize...] == img[BankLayout.headerSize...]
            else { fail("read back differs from what was sent") }
            print("written and read back: identical")
        default:
            break
        }
    } catch { fail("\(error)") }
#endif

default:
    fail(usage)
}

// Golden fixtures made by tools/golden/gen.mjs from the upstream JavaScript (see its header).
import Foundation
@testable import LoomKit

struct Manifest: Decodable {
    struct Pack: Decodable { var input: String; var packed: String }
    struct CRC: Decodable { var input: String; var crc: UInt32 }
    struct IMA: Decodable { var pcm, adpcm, checkpoints, decoded: String }
    struct Resample: Decodable { var x: String; var from, to: Int; var out: String; var length: Int }
    struct Length: Decodable { var n, from, to, length: Int }
    struct AtRate: Decodable { var x: String; var from, rate: Int; var loop: [Int]?; var s: String; var loopOut: [Int]? }
    struct Wav: Decodable { var file: String; var rate: Int; var x: String; var loop: [Int]? }
    struct WT: Decodable { var file: String; var frames: Int; var out: String }
    struct Name: Decodable { var input, clean: String; var note: Int }
    struct CutCase: Decodable { var count, n: Int; var even: [Int]? }
    struct Item: Decodable {
        var name: String
        var pcm: String?
        var wavetable: String?
        var root: Int?
        var loop: [Int]?
        var bars: Int?
        var rate: Int?
        var flags: UInt8
        var cuts: [Int]?
    }
    struct BankCase: Decodable { var items: [Item]; var image: String; var padded: Bool? }
    struct BankErr: Decodable { var what: String; var items: [Item] }
    struct Frames: Decodable { var image: String; var count: Int; var sysex: String; var timeouts: [Int] }
    struct Kept: Decodable { var image: String }
    struct Source: Decodable { var name: String; var x: String; var from: Int; var loop: [Int]?; var root: Int }
    struct Build: Decodable { var sources: [Source]; var rate: Int; var image: String }
    struct Room: Decodable { var users, factory: String; var cap: Int; var changed: [String]; var need: Int; var image: String? }
    struct Backup: Decodable { var file, image: String }

    var upstream: String
    var pack7: [Pack]
    var crc32: [CRC]
    var ima: [IMA]
    var resample: [Resample]
    var resampledLength: [Length]
    var atRate: [AtRate]
    var wav: [Wav]
    var wavetable: [WT]
    var names: [Name]
    var cuts: [CutCase]
    var bank: [BankCase]
    var bankErrors: [BankErr]
    var frames: [Frames]
    var kept: [Kept]
    var build: [Build]
    var makeRoom: Room
    var backup: Backup
}

enum Fixtures {
    static let dir: URL = Bundle.module.url(forResource: "Fixtures", withExtension: nil)!
    static let manifest: Manifest = {
        let d = try! Data(contentsOf: dir.appendingPathComponent("manifest.json"))
        return try! JSONDecoder().decode(Manifest.self, from: d)
    }()

    static func data(_ name: String) -> Data { try! Data(contentsOf: dir.appendingPathComponent(name)) }
    static func bytes(_ name: String) -> [UInt8] { [UInt8](data(name)) }
    static func int16(_ name: String) -> [Int16] { array(name) }
    static func uint32(_ name: String) -> [UInt32] { array(name) }
    static func float64(_ name: String) -> [Double] { array(name) }
    static func float32(_ name: String) -> [Double] { (array(name) as [Float]).map(Double.init) }

    static func array<T>(_ name: String) -> [T] {
        let d = data(name)
        return d.withUnsafeBytes { raw in Array(raw.bindMemory(to: T.self)) }
    }

    static func sample(_ it: Manifest.Item) -> BankSample {
        if let wt = it.wavetable {
            return BankSample(name: it.name, audio: .wavetable(bytes(wt)), rate: BankLayout.wavetableRate, flags: it.flags)
        }
        return BankSample(name: it.name, audio: .pcm(int16(it.pcm!)), root: it.root ?? 60,
                          loop: it.loop.map { SampleLoop($0[0], $0[1]) }, bars: it.bars ?? 0, rate: it.rate ?? 22050,
                          flags: it.flags, cuts: it.cuts)
    }
}

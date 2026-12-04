// SPDX-License-Identifier: MPL-2.0
// Ported from charlesvestal/fm1-loom app/web/samples/loom_samples.js (loom_samples.build, makeRoom)
// (Copyright (C) 2026 Charles Vestal).

/// A new sample before the bank's rate is chosen: a recording or a file's mono samples at their own rate.
public struct SourceSample: Sendable {
    public var name: String
    public var samples: [Double]
    public var sourceRate: Int
    /// The loop in source samples (a WAV's `smpl` loop), if any.
    public var loop: SampleLoop?
    public var root: Int
    public var bars: Int
    /// A rate of its own, or nil to let the builder pick the highest that fits.
    public var rate: Int?
    public var cuts: [Int]?

    public init(name: String, samples: [Double], sourceRate: Int, loop: SampleLoop? = nil, root: Int = 60,
                bars: Int = 0, rate: Int? = nil, cuts: [Int]? = nil) {
        self.name = name
        self.samples = samples
        self.sourceRate = sourceRate
        self.loop = loop
        self.root = root
        self.bars = bars
        self.rate = rate
        self.cuts = cuts
    }

    /// The sample at a bank rate: resampled, pre-emphasised and normalised as the upstream tools do.
    public func at(rate r: Int) -> BankSample {
        let (s, lp) = SampleDSP.atRate(samples, from: sourceRate, loop: loop.map { ($0.start, $0.end) }, rate: r)
        return BankSample(name: name, audio: .pcm(s), root: root, loop: lp.map { SampleLoop($0.0, $0.1) }, bars: bars,
                          rate: r, cuts: cuts)
    }
}

public enum BankItem: Sendable {
    /// Already at its rate: a sample read back, a wavetable, or 16-bit samples prepared elsewhere.
    case ready(BankSample)
    /// A new sample whose bank rate is chosen by `BankBuilder.build`.
    case source(SourceSample)

    var isFactory: Bool { if case let .ready(s) = self { s.isFactory } else { false } }

    func estimatedBytes(rate r: Int) -> Int {
        switch self {
        case let .ready(s): s.bytes
        case let .source(x):
            BankLayout.sampleBytes(n: SampleDSP.lengthAt(x.samples.count, from: x.sourceRate, rate: x.rate ?? r),
                                   cuts: x.cuts?.count ?? 0)
        }
    }
}

public enum BankBuilder {
    /// `loom_samples.build`: the bank from items in order. With `rate` nil, new samples without a rate of their
    /// own get the highest of `BankLayout.autoRates` at which everything fits. Returns the image and the rate chosen.
    public static func build(_ items: [BankItem], rate: Int? = nil) throws -> (image: [UInt8], rate: Int) {
        let own = items.filter { !$0.isFactory }.count
        if items.isEmpty || own > BankLayout.userSlots {
            throw BankError.count("1..\(BankLayout.userSlots) samples in the bank")
        }
        let tries = rate.map { [$0] } ?? BankLayout.autoRates
        for r in tries {
            let est = items.reduce(0) { $0 + $1.estimatedBytes(rate: r) }
            if est > BankLayout.maxData { continue }
            let smps = items.map { it -> BankSample in
                switch it {
                case let .ready(s): s
                case let .source(x): x.at(rate: x.rate ?? r)
                }
            }
            do { return (try Bank.image(smps), r) } catch BankError.tooLong { continue }
        }
        let last = tries[tries.count - 1]
        let need = items.reduce(0) { $0 + $1.estimatedBytes(rate: last) }
        let kb = { (v: Int) in String(format1(Double(v) / 1024)) }
        throw BankError.tooLong("too long: \(kb(need)) KB at \(last) Hz, the bank holds \(kb(BankLayout.maxData)) KB")
    }

    /// The factory entries of `factory` missing from `items` (by name).
    public static func factoryMissing(_ items: [BankSample], factory: [BankSample]) -> [BankSample] {
        factory.filter { f in !items.contains { $0.isFactory && $0.name == f.name } }
    }

    /// A stored sample at a lower rate: decoded, resampled, kept at its level (one more ADPCM generation).
    public static func atRateKept(_ it: BankSample, rate: Int) -> BankSample {
        let x = it.pcm.map(Double.init)
        let y = SampleDSP.resample(x, from: it.rate, to: rate)
        let s = y.map { Int16(max(-32768, min(32767, jsRound($0)))) }
        let loop = it.loop.map {
            SampleLoop(Int((Double($0.start) * Double(rate) / Double(it.rate)).rounded(.towardZero)),
                       min(s.count, Int((Double($0.end) * Double(rate) / Double(it.rate)).rounded(.towardZero))))
        }
        return BankSample(name: it.name, audio: .pcm(s), root: it.root, loop: loop, bars: it.bars, rate: rate,
                          flags: it.flags, cuts: it.cuts)
    }

    static func canShrink(_ it: BankSample, rate: Int) -> Bool {
        Cuts.valid(it.cuts, n: SampleDSP.resampledLength(it.count, from: it.rate, to: rate))
    }

    public struct Room: Sendable {
        public var items: [BankSample]
        /// The rate user samples above it were put at (0: nothing changed).
        public var cap: Int
        public var changed: [String]
        public var need: Int
    }

    /// Room for the factory set: the items and the factory entries they miss; if those don't fit, the user's stored
    /// samples above a rate put at it, the highest of `autoRates` that makes it fit. Nil when nothing does.
    public static func makeRoom(_ items: [BankSample], factory: [BankSample]) throws -> Room? {
        let all = items + factoryMissing(items, factory: factory)
        let need = all.reduce(0) { $0 + $1.bytes }
        func fits(_ list: [BankSample]) throws -> Bool {
            do { _ = try Bank.image(list); return true } catch BankError.tooLong { return false }
        }
        if try fits(all) { return Room(items: all, cap: 0, changed: [], need: need) }
        for cap in BankLayout.autoRates {
            var changed: [String] = []
            let next = all.map { it -> BankSample in
                // (Wavetables stay as they are: upstream's makeRoom would decode their int8 frames as ADPCM.)
                guard !it.isFactory, case .stored = it.audio, !it.isWavetable, it.rate > cap, canShrink(it, rate: cap)
                else { return it }
                let q = atRateKept(it, rate: cap)
                if !Cuts.valid(q.cuts, n: q.count) { return it }
                changed.append(it.name)
                return q
            }
            if !changed.isEmpty, try fits(next) { return Room(items: next, cap: cap, changed: changed, need: need) }
        }
        return nil
    }
}

/// `Number.toFixed(1)`-style formatting without Foundation's locale.
func format1(_ v: Double) -> String {
    let t = Int(jsRound(v * 10))
    return "\(t / 10).\(abs(t % 10))"
}

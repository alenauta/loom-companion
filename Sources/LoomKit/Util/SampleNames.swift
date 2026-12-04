// SPDX-License-Identifier: MPL-2.0
// Ported from charlesvestal/fm1-loom app/web/samples/loom_samples.js (Copyright (C) 2026 Charles Vestal).
import Foundation

public enum SampleNames {
    /// `sampleio.clean_name`: lower case, `[a-z0-9 _.-]`, trimmed, at most 11 characters ("sample" when empty).
    public static func clean(_ name: String) -> String {
        let lowered = name.lowercased().replacingOccurrences(of: "_", with: " ")
        let allowed = Set("abcdefghijklmnopqrstuvwxyz0123456789 _.-")
        let kept = String(lowered.filter { allowed.contains($0) })
        let trimmed = kept.trimmingCharacters(in: .whitespacesAndNewlines)
        return String((trimmed.isEmpty ? "sample" : trimmed).prefix(BankLayout.nameLength - 1))
    }

    // (immutable once made; NSRegularExpression isn't marked Sendable on every platform)
    nonisolated(unsafe) private static let noteRegex = try! NSRegularExpression(pattern: "(?<![A-Za-z])([A-G])([#b]?)(-?\\d)(?!\\d)")

    /// `sampleio.note_from_name`: "C4" / "F#3" / "Bb2" in a name (C4 = 60), else `default`.
    public static func noteFromName(_ name: String, default def: Int = 60) -> Int {
        let ns = name as NSString
        guard let m = noteRegex.firstMatch(in: name, range: NSRange(location: 0, length: ns.length)) else { return def }
        let letter = ns.substring(with: m.range(at: 1))
        let accidental = ns.substring(with: m.range(at: 2))
        let octave = Int(ns.substring(with: m.range(at: 3))) ?? 4
        let pcs: [String: Int] = ["C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11]
        let pc = (pcs[letter] ?? 0) + (accidental == "#" ? 1 : accidental == "b" ? -1 : 0)
        return max(0, min(127, (octave + 1) * 12 + pc))
    }

    private static let notes = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

    /// MIDI note number to a name, 60 -> "C4".
    public static func noteName(_ n: Int) -> String {
        notes[((n % 12) + 12) % 12] + String(Int((Double(n) / 12).rounded(.down)) - 1)
    }
}

import SwiftUI

/// Breaks a name into lines that each fill the width, first by size and then by stretching the letters.
struct NameFit: Hashable {
    /// Sizes in points. Lines come out near `ideal`, and never outside `smallest...largest`.
    struct Sizes: Hashable {
        let ideal, smallest, largest: CGFloat
        /// Whatever doesn't fit in these is cut off.
        var mostLines = 6
        static let card = Sizes(ideal: 40, smallest: 21, largest: 56)
        static let cardWithPicture = Sizes(ideal: 24, smallest: 17, largest: 34)
        /// One column, for the accessibility text sizes.
        static let wideCard = Sizes(ideal: 64, smallest: 48, largest: 84)
        /// The save page, where the whole name has to be readable. A long one is smaller, so the buttons below stay in view.
        static func poster(for name: String) -> Sizes { Sizes(ideal: min(104, max(48, 3200 / CGFloat(max(name.count, 1)))), smallest: 40, largest: 128, mostLines: 14) }
        /// The same, under a picture.
        static let posterWithPicture = Sizes(ideal: 48, smallest: 30, largest: 74, mostLines: 14)
    }

    struct Line: Hashable {
        let text: String
        let size, weight, width: CGFloat
        /// Room below for the tail of a g or y, which would touch the next line.
        var tail: CGFloat { text.contains(where: "gjpqy,;".contains) ? size * 0.09 : 0 }
    }

    private static let stretch: ClosedRange<CGFloat> = 75...125
    private static let bold: CGFloat = 850, thin: CGFloat = 300

    let lines: [Line]

    init(_ name: String, isGuess: Bool, width: CGFloat, sizes: Sizes) {
        var lines = Self.breakUp(name, width: width, sizes: sizes).map { Self.line($0, weight: Self.bold, width: width, sizes: sizes) }
        if isGuess { lines.insert(Self.line("Probably", weight: Self.thin, width: width, sizes: .init(ideal: sizes.ideal, smallest: sizes.smallest, largest: sizes.ideal * 1.05)), at: 0) }
        self.lines = lines
    }

    // MARK: Where to break

    private static func breakUp(_ name: String, width: CGFloat, sizes: Sizes) -> [String] {
        // At the smallest size, stretched as narrow as still looks normal.
        let widest = width / sizes.smallest * 1.18
        var words = name.split(whereSeparator: \.isWhitespace).prefix(40).flatMap { split(String($0), widest: widest) }
        var isCut = false
        while !words.isEmpty {
            var shown = words
            if isCut { shown[shown.count - 1] = shown[shown.count - 1].trimmingCharacters(in: .punctuationCharacters) + "…" }
            if let lines = bestLines(shown, width: width, widest: widest, sizes: sizes) { return lines }
            words.removeLast()
            isCut = true
        }
        return []
    }

    /// The breaks whose lines come closest to the ideal size, or nil when the words don't fit in `sizes.mostLines`.
    private static func bestLines(_ words: [String], width: CGFloat, widest: CGFloat, sizes: Sizes) -> [String]? {
        // best[lines][words]: the cheapest way to set the first `words` words in `lines` lines, and where its last line starts.
        var best = [[(cost: CGFloat, start: Int)?]](repeating: Array(repeating: nil, count: words.count + 1), count: sizes.mostLines + 1)
        best[0][0] = (0, 0)
        for start in words.indices {
            for end in start + 1...words.count {
                let ems = natural(words[start..<end].joined(separator: " "))
                if ems > widest, end > start + 1 { break }
                let size = width / ems
                let cost = pow(log(size / sizes.ideal), 2) + (size > sizes.largest * 1.18 ? 0.5 : 0)
                for count in 0..<sizes.mostLines {
                    guard let before = best[count][start] else { continue }
                    if cost + before.cost < best[count + 1][end]?.cost ?? .infinity { best[count + 1][end] = (cost + before.cost, start) }
                }
            }
        }
        func total(_ count: Int) -> CGFloat? {
            best[count][words.count].map { $0.cost / CGFloat(count) + CGFloat(count) * 0.004 + (count == 1 && words.count > 1 ? 0.4 : 0) }
        }
        guard var count = (1...sizes.mostLines).filter({ total($0) != nil }).min(by: { total($0)! < total($1)! }) else { return nil }
        var lines: [String] = [], end = words.count
        while count > 0, let start = best[count][end]?.start {
            lines.insert(words[start..<end].joined(separator: " "), at: 0)
            (count, end) = (count - 1, start)
        }
        return lines
    }

    /// A word too long for a line of its own, in pieces.
    private static func split(_ word: String, widest: CGFloat) -> [String] {
        let ems = natural(word)
        guard ems > widest, word.count > 1 else { return [word] }
        let letters = Array(word), pieces = min(letters.count, Int((ems / widest).rounded(.up)))
        // About equally long, so that no letter ends up alone.
        return (0..<pieces).map { piece in
            let (start, end) = (piece * letters.count / pieces, (piece + 1) * letters.count / pieces)
            // Hyphens belong to alphabets with capitals. Japanese, for one, just goes on.
            let isHyphenated = end < letters.count && letters[end - 1].isCased && letters[end].isCased
            return String(letters[start..<end]) + (isHyphenated ? "-" : "")
        }
    }

    /// Width in ems at normal stretch, so that width / ems is the size that fills a line.
    private static func natural(_ text: String) -> CGFloat { max(MonaSans.measure(text, size: 100, weight: bold, width: 100) / 100, 0.01) }

    // MARK: Filling a line

    private static func line(_ text: String, weight: CGFloat, width: CGFloat, sizes: Sizes) -> Line {
        func ems(_ stretch: CGFloat) -> CGFloat { max(MonaSans.measure(text, size: 100, weight: weight, width: stretch) / 100, 0.01) }
        let size = min(sizes.largest, max(sizes.smallest, width / ems(100)))
        var (low, high) = (stretch.lowerBound, stretch.upperBound)
        for _ in 0..<8 {
            let middle = (low + high) / 2
            if ems(middle) * size < width { low = middle } else { high = middle }
        }
        return Line(text: text, size: min(size, width / ems(low)), weight: weight, width: low)
    }
}

/// A name that fills its width. Decoration for VoiceOver, which reads the card as one.
struct FittedName: View {
    let fit: NameFit

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(fit.lines.enumerated()), id: \.offset) { _, line in
                Text(verbatim: line.text)
                    .font(Font(MonaSans.font(size: line.size, weight: line.weight, width: line.width)))
                    .kerning(line.size * MonaSans.tracking)
                    .lineLimit(1)
                    .fixedSize()
                    .frame(height: line.size * 0.98)
                    .padding(.bottom, line.tail)
            }
        }
    }
}

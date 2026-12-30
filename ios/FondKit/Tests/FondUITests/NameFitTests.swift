import CoreGraphics
import Testing
@testable import FondUI

struct NameFitTests {
    private let width: CGFloat = 155
    private func fit(_ name: String, isGuess: Bool = false) -> [NameFit.Line] { NameFit(name, isGuess: isGuess, width: width, sizes: .card).lines }
    private func measured(_ line: NameFit.Line) -> CGFloat { MonaSans.measure(line.text, size: line.size, weight: line.weight, width: line.width) }

    static let names = [
        "Tiny Noodle Bar", "Casa Lume", "One-pan orzo with lemon and feta", "Ox", "Mum’s", "Smörgåstårta", "Phở bò Hà Nội", "東京ラーメン横丁", "Кафе Пушкинъ",
        "Llanfairpwllgwyngyll Tearooms", "Donaudampfschifffahrtsgesellschaftskapitän", "👩‍🍳🍜", "مطعم البيت", "a b c d e f g h i j k l m n o p q r s t u v w x y z",
        "Grandma’s 24-hour slow-roasted pork shoulder with crackling, apple sauce and gravy", String(repeating: "wine ", count: 200), String(repeating: "x", count: 500),
    ]

    @Test(arguments: names) func everyLineFitsAndCanBeRead(name: String) {
        let lines = fit(name)
        #expect(!lines.isEmpty && lines.count <= NameFit.Sizes.card.mostLines)
        for line in lines {
            #expect(measured(line) <= width + 0.5, "\(line.text)")
            #expect(line.size >= 17, "\(line.text)")
        }
    }

    @Test func aPosterShowsTheWholeOfALongName() {
        let name = "The tiny bakery behind the station that sells out of cardamom buns before nine every single morning"
        let lines = NameFit(name, isGuess: true, width: 361, sizes: .poster(for: name)).lines
        #expect(lines.map(\.text).joined(separator: " ") == "Probably " + name)
        #expect(lines.map(\.size).reduce(0, +) < 480)
        for line in lines { #expect(measured(line) <= 361.5, "\(line.text)") }
    }

    @Test func linesFillTheCard() {
        for line in fit("Where to eat in Margate") + fit("Slow tomato butter beans") { #expect(measured(line) > width * 0.9, "\(line.text)") }
    }

    @Test func keepsEveryWordUntilThereIsNoRoom() {
        #expect(fit("One-pan orzo with lemon and feta").map(\.text).joined(separator: " ") == "One-pan orzo with lemon and feta")
        #expect(fit(Self.names[14]).last?.text.hasSuffix("…") == true)
    }

    @Test func aWordInPiecesLeavesNoLetterAlone() {
        for site in ["cookiesandkitchens.com", "recipekitchens.com"] {
            let pieces = NameFit(site, isGuess: false, width: 162, sizes: .card).lines.map(\.text)
            #expect(pieces.count == 2 && pieces.allSatisfy { $0.count > 5 && !$0.contains(" ") }, "\(pieces)")
        }
    }

    @Test func onlyAlphabetsWithCapitalsGetHyphens() {
        #expect(fit("Llanfairpwllgwyngyll").first?.text.hasSuffix("-") == true)
        #expect(!fit(String(repeating: "東京", count: 12)).contains { $0.text.contains("-") })
    }

    @Test func aGuessStartsWithAThinProbably() {
        let lines = fit("Casa Lume", isGuess: true)
        #expect(lines.first?.text == "Probably" && lines[0].weight < lines[1].weight)
        #expect(measured(lines[0]) > width * 0.9)
    }

    @Test func nothingToSayIsNoLines() { #expect(fit("  ").isEmpty) }
}

struct MasonryTests {
    @Test func eachCardGoesInTheShortestColumn() {
        let (cards, height) = Masonry.arrange([100, 150, 80, 60], columns: 2, gap: 8)
        #expect(cards.map(\.column) == [0, 1, 0, 1])
        #expect(cards.map(\.y) == [0, 0, 108, 158])
        #expect(height == 218)
    }

    @Test func nothingTakesNoRoom() { #expect(Masonry.arrange([], columns: 2, gap: 8).height == 0) }
}

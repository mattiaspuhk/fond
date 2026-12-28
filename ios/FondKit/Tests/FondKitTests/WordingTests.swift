import Testing
@testable import FondKit

struct WordingTests {
    private func read(_ places: String, title: String? = nil, state: String = "read") throws -> [String?] {
        let made = try decoded(save("a", (title.map { #""title":{"value":"\#($0)","source":"estimated"},"# } ?? "") + #""places":[\#(places)],"state":"\#(state)""#))
        return [made.headline, made.detail]
    }
    private let london = #","city":{"value":"London","source":"estimated"}"#
    private let soho = #","area":{"value":"Soho","source":"creator"}"#
    private let bao = #"{"name":"Bao","source":"creator""#

    @Test func marksWhatTheCreatorDidNotSay() throws {
        #expect(try read(bao + soho + london + "}") == ["Bao", "Soho, probably London"])
        #expect(try read(bao + london + "}") == ["Bao", "Probably London"])
        #expect(try read(bao + #","city":{"value":"London","source":"creator"}}"#) == ["Bao", "London"])
        #expect(try read(#"{"name":"Bao","source":"estimated""# + london + "}") == ["Probably Bao", "London"])
    }

    @Test func aCardKnowsWhenItsNameIsAGuess() throws {
        let guess = try decoded(save("a", #""places":[{"name":"Bao","source":"estimated"}],"state":"read""#))
        #expect(guess.isGuess && guess.name == "Bao")
        let title = try decoded(save("a", #""title":{"value":"Buns","source":"estimated"},"places":[],"state":"read""#))
        #expect(!title.isGuess)
    }

    @Test func leavesOutAGuessedAreaAndACityNamedTwice() throws {
        #expect(try read(bao + #","area":{"value":"Soho","source":"estimated"}}"#) == ["Bao", nil])
        #expect(try read(bao + #","area":{"value":"London","source":"creator"}"# + london + "}") == ["Bao", "London"])
        #expect(try read(bao + #","country":{"value":"Japan","source":"creator"}}"#) == ["Bao", "Japan"])
    }

    @Test func severalPlacesAreCounted() throws {
        #expect(try read("\(bao)},\(bao)}", title: "Buns in Soho") == ["Buns in Soho", "2 places"])
        #expect(try read("\(bao)},\(bao)}") == ["2 places", nil])
    }

    @Test func withoutAPlaceItIsTheTitleOrHowFarWeAre() throws {
        #expect(try read("", title: "A linen jacket") == ["A linen jacket", nil])
        #expect(try read("", state: "reading") == ["Looking at this one", nil])
        #expect(try read("", state: "read") == ["Saved post", nil])
        #expect(try read("", state: "unreadable") == ["Couldn't read this post", nil])
    }
}

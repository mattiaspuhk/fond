import Foundation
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

struct SavePageWordingTests {
    private func made(_ place: String, _ more: String = "") throws -> Save { try decoded(save("a", #""places":[\#(place)],"state":"read"\#(more)"#)) }

    @Test func everyFactSaysWhereItCameFrom() throws {
        let place = #"{"name":"Bao","source":"creator","area":{"value":"Soho","source":"creator"},"city":{"value":"London","source":"estimated"}}"#
        #expect(try made(place).facts.map { "\($0.text): \($0.source)" } == ["Soho: The creator said so", "Probably London: Fond's guess"])
        let confirmed = #"{"name":"Casa Lume","source":"estimated","confirmed":true,"city":{"value":"Porto","source":"estimated"}}"#
        #expect(try made(confirmed).facts.map { "\($0.text): \($0.source)" } == ["Porto: You said so"])
        #expect(try made(#"{"name":"A","source":"creator"},{"name":"B","source":"creator"}"#).facts.isEmpty)
    }

    /// The server checks its own links against the same file.
    @Test func mapsLinksAreTheSameAsTheServers() throws {
        struct Case: Decodable { let about: String, place: Place, apple: String, google: String }
        let file = URL(filePath: #filePath).appending(path: "../../../../../server/fixtures/fake/maps-links.json").standardized
        for item in try JSONDecoder().decode([Case].self, from: Data(contentsOf: file)) {
            #expect(item.place.mapsLink(in: .apple).absoluteString == item.apple, "\(item.about)")
            #expect(item.place.mapsLink(in: .google).absoluteString == item.google, "\(item.about)")
        }
    }

    @Test func suggestsTheirWordsForTheCardAndNeverAWrongGuessedCity() throws {
        func suggest(_ typed: String, in town: String?, fond city: String, _ source: String = "estimated") throws -> [String] {
            let place = try made(#"{"name":"Casa Lume","source":"estimated","city":{"value":"\#(city)","source":"\#(source)"}}"#).places[0]
            let words = place.suggestion(for: typed, in: town)
            return [words.name, words.city]
        }
        #expect(try suggest(" Casa Lume, Porto ", in: "Porto", fond: "Porto") == ["Casa Lume", "Porto"])
        #expect(try suggest("Casa Lume, Porto", in: "Porto-Vecchio", fond: "Porto") == ["Casa Lume", ""])
        #expect(try suggest("Casa Lume, Porto", in: nil, fond: "Porto") == ["Casa Lume", "Porto"])
        #expect(try suggest("Bao London", in: "London", fond: "Porto") == ["Bao", "London"])
        #expect(try suggest("bao sao paulo", in: "São Paulo", fond: "Porto") == ["bao", "sao paulo"])
        #expect(try suggest("Bao", in: "London", fond: "Porto") == ["Bao", ""])
        #expect(try suggest("Bao", in: "Lisboa", fond: "Lisbon", "creator") == ["Bao", "Lisbon"])
        #expect(try suggest("Porto", in: "Porto", fond: "Porto") == ["Porto", "Porto"])
        #expect(try suggest("Newport", in: "Port", fond: "Port") == ["Newport", "Port"])
    }

    @Test func saysWhyThereIsNothingToPlay() throws {
        #expect(try made("").origin().hasPrefix("Saved from your shared collection "))
        #expect(try !made("", #","url":"https://www.instagram.com/reel/FAKE/""#).origin().contains("nothing to play"))
    }
}

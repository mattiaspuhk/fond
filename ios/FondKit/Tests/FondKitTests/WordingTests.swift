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

    @Test func aPageSaysTheStreet() throws {
        let made = try decoded(save("a", #""places":[{"name":"Bao","source":"website","address":{"value":"1 Fake Street","source":"website"},"city":{"value":"London","source":"website"}}],"state":"read""#))
        #expect(made.detail == "1 Fake Street, London" && made.facts.map(\.text) == ["1 Fake Street", "London"] && made.facts[0].source == "From the website")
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

struct TipWordingTests {
    private func made(_ tips: String..., places: [String] = [], more: String = "", state: String = "read", category: String = "food_place") throws -> Save {
        let places = places.map { #"{"name":"\#($0)","source":"creator","city":{"value":"London","source":"creator"}}"# }
        return try decoded(save("a", #""places":[\#(places.joined(separator: ","))],"tips":[\#(tips.joined(separator: ","))],"state":"\#(state)"\#(more)"#, category: category))
    }
    private func tip(_ kind: String, _ text: String, _ place: String? = nil) -> String {
        #"{"kind":"\#(kind)","text":"\#(text)","source":"creator"\#(place.map { #","place":"\#($0)""# } ?? "")}"#
    }

    @Test func tipsOfOneKindShareARowInTheOrderPeopleNeedThem() throws {
        let bao = try made(tip("booking", "Walk-ins only"), tip("get", "Pork bun"), tip("get", "Peanut milk"), places: ["Bao"])
        #expect(bao.tipGroups == [TipGroup(kind: .get, label: "What to order", texts: ["Pork bun", "Peanut milk"]), TipGroup(kind: .booking, label: "Booking", texts: ["Walk-ins only"])])
        #expect(try made(tip("get", "Linen jacket"), category: "outfit").tipGroups.map(\.label) == ["The pieces"])
        #expect(try made(tip("when", "Ten minutes"), category: "home_tech").tipGroups.map(\.label) == ["Time"])
        #expect(try made().tipGroups.isEmpty)
    }

    @Test func aTipAboutOneOfSeveralPlacesStandsWithIt() throws {
        let day = try made(tip("why", "The tiles", "Azulejo"), tip("when", "All closed on Mondays"), tip("get", "Fish", "Gone"), places: ["Azulejo", "Bao"])
        #expect(day.places.map { day.tips(for: $0).map(\.text) } == [["The tiles"], []])
        #expect(day.tipGroups.map(\.texts) == [["Gone: Fish"], ["All closed on Mondays"]]) // a place without a row is named
        let one = try made(tip("get", "Pork bun", "Bao"), places: ["Bao"])
        #expect(one.tips(for: one.places[0]).isEmpty && one.tipGroups.map(\.texts) == [["Pork bun"]])
    }

    @Test func aCardSaysWhyOnceAndOnlyWhenItWasRead() throws {
        #expect(try made(places: ["Bao"], more: #","line":"Pork buns""#).reason == "Pork buns")
        #expect(try made(places: ["Bao"], more: #","line":"bao""#).reason == nil)
        #expect(try made(places: ["Bao"], more: #","line":"London""#).reason == nil)
        #expect(try made(more: #","line":"Pork buns""#, state: "reading").reason == nil)
        #expect(try made().reason == nil)
    }
}

struct PauseWordingTests {
    private func reading(_ more: String = "") throws -> Save { try decoded(save("a", #""places":[],"state":"reading"\#(more)"#)) }

    @Test func saysHowManyWaitAndUntilWhen() throws {
        let now = Date.now // which the decoder in these tests gives every date
        let paused = try reading(#","paused_until":"2026-12-31T00:05:00.000Z""#)
        let earlier = now.addingTimeInterval(-3600)
        let one = try #require([paused, try reading()].pause(now: earlier))
        #expect(one.hasPrefix("Fond has reached its limit for the day. 1 save is waiting, and it goes on "))
        #expect([paused, paused].pause(now: earlier)?.contains("2 saves are waiting") == true)
    }

    @Test func saysNothingWhenNothingWaitsOrTheTimeHasCome() throws {
        #expect(try [reading()].pause() == nil)
        #expect(try [reading(#","paused_until":"2026-12-31T00:05:00.000Z""#)].pause(now: .now.addingTimeInterval(60)) == nil)
    }
}

struct RecipeWordingTests {
    private func made(_ recipe: String, category: String = "recipe") throws -> Save {
        try decoded(save("a", #""title":{"value":"Orzo","source":"estimated"},"places":[],"state":"read","recipe":{"steps":[],\#(recipe)}"#, category: category))
    }
    private func ingredient(_ more: String, source: String = "creator") throws -> Ingredient {
        try #require(try made(#""ingredients":[{"name":"miso","source":"\#(source)","optional":false\#(more)}]"#).recipe?.ingredients.first)
    }

    @Test func everyAmountSaysWhoGaveIt() throws {
        func read(_ source: String) throws -> [String?] {
            let made = try ingredient(#","amount":{"value":"2 tbsp","source":"\#(source)"}"#)
            return [made.headline, made.howMuch, made.origin]
        }
        #expect(try read("creator") == ["Miso", "2 tbsp", "The creator said so"])
        #expect(try read("website") == ["Miso", "2 tbsp", "From the website"])
        #expect(try read("estimated") == ["Miso", "Probably 2 tbsp", "Fond's guess"])
        let none = try ingredient("")
        #expect([none.howMuch, none.origin] == [nil, "Amount not given"])
        #expect(try ingredient("", source: "website").origin == "From the website, amount not given")
    }

    @Test func anIngredientNobodyNamedIsAGuessAsAWhole() throws {
        let guess = try ingredient(#","amount":{"value":"2 tbsp","source":"creator"}"#, source: "estimated")
        #expect([guess.headline, guess.howMuch, guess.origin] == ["Probably miso", "2 tbsp", "Fond's guess"])
        #expect(try ingredient("", source: "estimated").origin == "Fond's guess, amount not given")
    }

    @Test func voiceOverReadsUnitsAsWords() throws {
        #expect(try ingredient(#","amount":{"value":"2 tbsp","source":"creator"}"#).spoken == "2 tablespoons miso, The creator said so")
        #expect(try ingredient(#","amount":{"value":"250g","source":"estimated"},"preparation":"chopped""#).spoken == "Probably 250 grams miso, chopped, Fond's guess")
        #expect(try ingredient(#","amount":{"value":"1 tbsp","source":"estimated"}"#).spoken == "Probably 1 tablespoon miso, Fond's guess")
        #expect(try ingredient(#","amount":{"value":"a splash","source":"creator"}"#).spoken == "a splash miso, The creator said so")
    }

    @Test func servingsAndTime() throws {
        func facts(_ more: String) throws -> [String]? { try made(#""ingredients":[],\#(more)"#).recipe?.facts.map { "\($0.text): \($0.source)" } }
        #expect(try facts(#""servings":{"value":4,"up_to":6,"source":"creator"},"minutes":{"value":75,"source":"estimated"}"#) == ["Serves 4–6: The creator said so", "Probably 1 hour 15 minutes: Fond's guess"])
        #expect(try facts(#""servings":{"value":12,"makes":"cookies","source":"website"}"#) == ["Makes 12 cookies: From the website"])
        #expect(try facts(#""servings":{"value":2,"source":"estimated"}"#) == ["Probably serves 2: Fond's guess"])
    }

    @Test func aCardShowsTheTimeOnlyWhenSomebodySaidIt() throws {
        #expect(try made(#""ingredients":[],"minutes":{"value":25,"source":"creator"}"#).detail == "25 minutes")
        #expect(try made(#""ingredients":[],"minutes":{"value":25,"source":"estimated"}"#).detail == nil)
        #expect(try made(#""ingredients":[],"minutes":{"value":25,"source":"creator"}"#, category: "other").detail == nil)
    }

    @Test func componentsKeepTheirOrderAndThePageHasToBeSafe() throws {
        let one = #"{"name":"a","source":"creator","optional":false"#
        let recipe = try #require(try made(#""ingredients":[\#(one)},\#(one),"part":"sauce"},\#(one),"part":"sauce"},\#(one)}],"website_url":"javascript:alert(1)""#).recipe)
        #expect(recipe.parts.map { "\($0.name ?? "-") \($0.ingredients.count)" } == ["- 1", "sauce 2", "- 1"])
        #expect(recipe.website == nil)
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

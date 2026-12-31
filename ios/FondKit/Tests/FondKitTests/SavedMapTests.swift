import CoreLocation
import Foundation
import Testing
@testable import FondKit

private func spot(_ id: String, _ name: String, city: String? = nil, within: [String] = [], country: String? = nil, address: String? = nil, isFood: Bool = true, at: Double = 0) -> Spot {
    Spot(id: id, name: name, city: city, within: within, country: country, address: address, isFood: isFood, isSight: !isFood, location: CLLocation(latitude: at, longitude: 0), item: nil)
}

/// Apple Maps, but FAKE. One degree is about 111 km.
@MainActor private final class FakeAppleMap: AppleMap {
    var spots: [String: Spot] = [:], results: [String: [Spot]] = [:], cities: [String: Spot] = [:]
    var fails: (any Error)?
    /// Which questions, counted from 0, get "no such place" because there were too many.
    var tooSoon: Range<Int> = 0..<0
    private(set) var asked: [String] = []

    func spot(_ placeID: String) async throws -> Spot? {
        try log(placeID)
        return tooSoon.contains(asked.count - 1) ? nil : spots[placeID]
    }
    func search(_ words: String) async throws -> [Spot] { try log(words); return results[words] ?? [] }
    func city(_ name: String) async throws -> Spot? { try log("city \(name)"); return cities[name] }
    private func log(_ words: String) throws {
        asked.append(words)
        if let fails { self.fails = nil; throw fails }
    }
}

@MainActor struct MapMatchTests {
    private func wanted(_ name: String, area: String? = nil, city: String? = nil, country: String? = nil, _ category: FondKit.Category = .foodPlace) -> Wanted {
        func detail(_ value: String?) -> Components.Schemas.Detail? { value.map { .init(value: $0, source: .creator) } }
        return Wanted(Place(name: name, source: .creator, area: detail(area), city: detail(city), country: detail(country)), in: category)
    }
    private func match(_ wanted: Wanted, _ spots: Spot..., middle: Spot? = nil) async throws -> String? { try await wanted.match(in: spots) { _ in middle }?.id }

    @Test func needsBothTheNameAndTheCity() async throws {
        let bao = spot("1", "BAO", city: "London", within: ["London", "England"], country: "GB")
        #expect(try await match(wanted("Bao", city: "London"), bao) == "1")
        #expect(try await match(wanted("Bao", city: "london", country: "UK"), bao) == "1")
        #expect(try await match(wanted("Bao", city: "Leeds"), bao) == nil)
        #expect(try await match(wanted("Bao", city: "London", country: "Canada"), bao) == nil)
        #expect(try await match(wanted("Bao"), bao) == nil)
        #expect(try await match(wanted("Bao", country: "UK"), bao) == nil)
        #expect(try await match(wanted("Buns", city: "London"), bao) == nil)
    }

    @Test func aLongerNameCountsOnlyWhenTheRestSaysWhereOrWhatItIs() async throws {
        func fits(_ mine: String, _ theirs: String, area: String? = nil, isFood: Bool = true) async throws -> Bool {
            try await match(wanted(mine, area: area, city: "Lisbon"), spot("1", theirs, city: "Lisbon", isFood: isFood)) != nil
        }
        #expect(try await fits("Café Lumé", "Cafe Lume"))
        #expect(try await fits("Ann’s", "Anns Restaurant"))
        #expect(try await fits("The Lume", "Lume Lisbon"))
        #expect(try await fits("Lume", "Lume Alfama", area: "Alfama"))
        #expect(try await !fits("Lume", "Lume Alfama"))
        #expect(try await !fits("Lume", "Lume Lisbon", isFood: false)) // could be a shop
        #expect(try await !fits("St. Lume", "St Lume Bakery"))
        #expect(try await !fits("Lume", "Casa Lume"))
        #expect(try await !fits("Lume Bar", "Bar Luma"))
        #expect(try await !fits("Lisbon", "Bar"))
    }

    /// 0.01 is about 1.1 km.
    @Test func hasToBeInTheNeighbourhoodWhenAppleKnowsIt() async throws {
        let city = spot("c", "Leeds", at: 1), lume = spot("1", "Lume", city: "Leeds", at: 1.05), other = spot("2", "Lume", city: "Leeds", at: 1.08)
        func find(_ found: Spot..., dock: Spot?, first: [Spot] = []) async throws -> String? {
            let apple = FakeAppleMap()
            apple.results = ["Lume, Dock, Leeds": first, "Lume, Leeds": found]
            apple.cities = ["Leeds": city]
            apple.cities["Dock, Leeds"] = dock
            return try await wanted("Lume", area: "Dock", city: "Leeds").find(search: apple.search, middle: apple.city)?.id
        }
        func dock(at: Double, _ name: String = "The Dock", radius: Double = 0) -> Spot {
            var dock = spot("d", name, at: at)
            dock.radius = radius
            return dock
        }
        #expect(try await find(lume, dock: dock(at: 1.055)) == "1")
        #expect(try await find(lume, other, dock: dock(at: 1.081)) == "2") // tells the branches apart
        #expect(try await find(lume, dock: dock(at: 1.08)) == nil) // it's elsewhere
        #expect(try await find(dock: dock(at: 1.08), first: [lume]) == nil)
        #expect(try await find(lume, dock: dock(at: 1.07, radius: 2500)) == "1") // a big one
        #expect(try await find(lume, dock: dock(at: 1.08, radius: 9000)) == nil) // half the city
        // When Apple doesn't know it, it's as if nobody had said it.
        for unknown in [nil, city, dock(at: 1.08, "Dockstreet"), dock(at: 9)] {
            #expect(try await find(lume, dock: unknown) == "1")
            #expect(try await find(lume, other, dock: unknown) == nil)
            #expect(try await find(lume, spot("3", "Lume Bakery Dock", city: "Leeds", at: 1.08), dock: unknown) == nil) // may be the one that is meant
        }
    }

    @Test func asksAgainWithoutTheNeighbourhoodOnlyWhenItHasTo() async throws {
        func asked(_ wanted: Wanted, finds: [String: [Spot]] = [:]) async throws -> [String] {
            let apple = FakeAppleMap()
            apple.results = finds
            _ = try await wanted.find(search: apple.search, middle: apple.city)
            return apple.asked.filter { !$0.hasPrefix("city") }
        }
        let inDock = wanted("Lume", area: "Dock", city: "Leeds")
        #expect(try await asked(inDock) == ["Lume, Dock, Leeds", "Lume, Leeds"])
        #expect(try await asked(inDock, finds: ["Lume, Dock, Leeds": [spot("1", "Lume", city: "Leeds")]]) == ["Lume, Dock, Leeds"])
        #expect(try await asked(wanted("Lume", city: "Leeds")) == ["Lume, Leeds"])
        #expect(try await asked(wanted("Lume", area: "Dock")) == ["Lume, Dock"])
    }

    // MARK: With an address

    private func page(_ name: String, at address: String, in city: String? = "Leeds", _ category: FondKit.Category = .foodPlace) -> Wanted {
        func detail(_ value: String) -> Components.Schemas.Detail { .init(value: value, source: .website) }
        return Wanted(Place(name: name, source: .website, address: detail(address), city: city.map(detail)), in: category)
    }
    private func branch(_ id: String, _ name: String = "Lumo", at address: String?) -> Spot { spot(id, name, city: "Leeds", address: address, at: Double(id)!) }

    @Test func anAddressTellsBranchesApart() async throws {
        let (mill, dock) = (branch("1", "Lumo Mill", at: "12 Saint Martin's Lane, Leeds"), branch("2", "Lumo Dock", at: "7 Dock Street, Leeds"))
        #expect(try await match(page("Lumo", at: "12 Upper St. Martin’s Lane"), mill, dock) == "1")
        #expect(try await match(page("Lumo", at: "7 Dock St"), mill, dock) == "2")
        #expect(try await match(page("Lumo Dock", at: "Unit 5, 7 Dock Street, Leeds"), mill, dock) == "2")
        #expect(try await match(page("Lumo", at: "7 Mill Street"), mill, dock) == nil) // the number alone isn't enough
        #expect(try await match(page("Lumo", at: "9 Dock Street"), mill, dock) == nil) // nor is the street
        #expect(try await match(page("Other", at: "7 Dock Street"), mill, dock) == nil)
        #expect(try await match(page("Lumo", at: "7 Dock Street", in: "Porto"), mill, dock) == nil)
        #expect(try await match(page("Lumo", at: "7 Dock Street", .travelSpot), mill, dock) == nil) // a restaurant
    }

    @Test func theOnlyBranchOnTheMapMayBeAnotherOne() async throws {
        #expect(try await match(page("Lumo", at: "7 Dock Street"), branch("1", at: "22 Kingly Road, Leeds")) == nil)
        #expect(try await match(page("Lumo", at: "7 Dock Street"), branch("1", at: "22 Kingly Road, Leeds"), branch("2", at: "Dock Street, Leeds")) == "2")
        for unclear in ["Dock Street, Leeds", "7 Quay Road, Leeds", "Leeds", nil] { #expect(try await match(page("Lumo", at: "7 Dock Street"), branch("1", at: unclear)) == "1") }
    }

    @Test func asksAgainWithoutTheAddress() async throws {
        let apple = FakeAppleMap(), wanted = page("Lumo", at: "7 Dock Street")
        func find() async throws -> String? { try await wanted.find(search: apple.search, middle: apple.city)?.id }
        apple.results = ["Lumo, Leeds": [branch("1", "Lumo Mill", at: "1 Mill Lane"), branch("2", "Lumo Dock", at: "7 Dock Street")]]
        #expect(try await find() == "2")
        #expect(apple.asked == ["Lumo, 7 Dock Street, Leeds", "Lumo, Leeds"]) // and never where the street is
        apple.results = ["Lumo, Leeds": [branch("1", at: nil), branch("2", "Lumo Dock", at: nil)]]
        #expect(try await find() == nil)
        apple.results = ["Lumo, Leeds": [branch("1", at: nil), branch("2", "Lumo Mill", at: "1 Mill Lane")]]
        #expect(try await find() == "1") // the other one is surely elsewhere
    }

    @Test func severalBranchesAreForThePersonToTellApart() async throws {
        let (one, two) = (spot("1", "Lumo", city: "Leeds", at: 1), spot("2", "Lumo", city: "Leeds", at: 1.02))
        #expect(try await match(wanted("Lumo", city: "Leeds"), one, two) == nil)
        #expect(try await match(wanted("Lumo", city: "Leeds"), one, spot("2", "Lumo", city: "Leeds", at: 1.0001)) == "1") // the same one twice
        #expect(try await match(wanted("Lumo", city: "Leeds"), spot("3", "Lumo Leeds", city: "Leeds", at: 2), one) == "1") // the exact name wins
    }

    @Test func aCityCanHaveAnotherNameWhenItIsRightThere() async throws {
        let lume = spot("1", "Lume", city: "København K", within: ["København K", "Denmark"], country: "DK", at: 55.68)
        let lookingFor = wanted("Lume", city: "Copenhagen", country: "Denmark")
        #expect(try await match(lookingFor, lume, middle: spot("c", "Copenhagen", country: "DK", at: 55.67)) == "1")
        #expect(try await match(lookingFor, lume, middle: spot("c", "Copenhagen", country: "DK", at: 55.5)) == nil)
        #expect(try await match(lookingFor, lume) == nil)
        #expect(try await match(wanted("Lume", city: "Tokyo"), spot("1", "Lume", city: "Chuo", within: ["Chuo", "Tokyo", "Japan"], country: "JP")) == "1")
        #expect(try await match(wanted("Lume", city: "Porto"), spot("1", "Lume", city: "Porto-Vecchio", within: ["Porto-Vecchio", "France"], country: "FR")) == nil)
    }

    @Test func aSightNeedsNoCityButThenItsExactName() async throws {
        let lake = spot("1", "Lake Lume, Slovenia", city: "Lume", country: "SI", isFood: false)
        #expect(try await match(wanted("Lake Lume", country: "Slovenia", .travelSpot), lake) == "1")
        #expect(try await match(wanted("Lake", country: "Slovenia", .travelSpot), lake) == nil)
        #expect(try await match(wanted("Lake Lume", country: "Italy", .travelSpot), lake) == nil)
        #expect(try await match(wanted("Lake Lume", .travelSpot), lake) == nil)
        #expect(try await match(wanted("Lake Lume", country: "Slovenia", .travelSpot), spot("2", "Lake Lume", country: "SI")) == nil) // a restaurant
    }
}

@MainActor struct MapSuggestionsTests {
    private func suggested(_ name: String, area: String? = nil, city: String? = "Leeds", country: String? = nil, on street: String? = nil, a category: FondKit.Category = .foodPlace, _ spots: Spot..., middles: [String: Spot] = [:]) async throws -> [String] {
        func detail(_ value: String?) -> Components.Schemas.Detail? { value.map { .init(value: $0, source: .creator) } }
        let wanted = Wanted(Place(name: name, source: .creator, address: detail(street), area: detail(area), city: detail(city), country: detail(country)), in: category)
        return try await wanted.suggestions(in: spots) { middles[$0] }.map(\.id)
    }
    private func food(_ id: String, _ name: String, city: String = "Leeds", at: Double = 1, address: String? = nil) -> Spot {
        var spot = spot(id, name, city: city, at: at)
        (spot.address, spot.fullAddress) = (address, address)
        return spot
    }
    private func sight(_ id: String, _ name: String, city: String? = "Leeds", country: String? = nil, at: Double = 1, hasKind: Bool = true) -> Spot {
        var spot = spot(id, name, city: city, country: country, isFood: false, at: at)
        spot.hasKind = hasKind
        return spot
    }

    @Test func asksAboutTheSamePlaceByAnotherName() async throws {
        #expect(try await suggested("Castelo de São Lume", a: .travelSpot, sight("1", "Leeds Castle")) == ["1"]) // only says what it is
        #expect(try await suggested("Lume Palace", a: .travelSpot, sight("1", "National Palace of Lume")) == ["1"])
        #expect(try await suggested("Lume Museum of Modern Art", a: .travelSpot, sight("1", "Lume")) == ["1"])
        #expect(try await suggested("LMAT", a: .travelSpot, sight("1", "Lume Museum of Art and Technology")) == ["1"])
        #expect(try await suggested("Lume Museum", a: .travelSpot, sight("1", "Lumemuseet")) == ["1"])
        #expect(try await suggested("Lumedriorg Park", a: .travelSpot, sight("1", "Lumedrioru park")) == ["1"])
        #expect(try await suggested("Time Out Market", food("1", "TimeOut Leeds")) == ["1"])
        #expect(try await suggested("Lume Coffee Bar", food("1", "Lume Dock")) == ["1"])
        #expect(try await suggested("Da Lume al 29", food("1", "Da Lume", address: "Dock Street 29, Leeds")) == ["1"])
        #expect(try await suggested("King Street Pizza", food("1", "King St. Pizza")) == ["1"])
    }

    @Test func asksNothingWhenNoneIsLikely() async throws {
        #expect(try await suggested("Lume", food("1", "Casa")).isEmpty)
        #expect(try await suggested("Lume", food("1", "Lume Bakery")).isEmpty)
        #expect(try await suggested("Olive & Lume", food("1", "Olive")).isEmpty)
        #expect(try await suggested("Lume", sight("1", "Lume")).isEmpty) // not a restaurant
        #expect(try await suggested("Lume", food("1", "Lume Dock", city: "Porto")).isEmpty)
        #expect(try await suggested("Lume", city: nil, food("1", "Lume")).isEmpty) // could be anywhere
        #expect(try await suggested("Lume Palace", a: .travelSpot, sight("1", "Lume Park")).isEmpty)
        #expect(try await suggested("Lume Tower", a: .travelSpot, sight("1", "Casa Tower")).isEmpty) // has a name of its own
        #expect(try await suggested("Lume", a: .travelSpot, sight("1", "Lume Walking Tour", hasKind: false)).isEmpty)
        #expect(try await suggested("Lume Viewpoint", a: .travelSpot, sight("1", "Leeds Castle"), sight("2", "Leeds Park")).isEmpty)
        #expect(try await suggested("Lume", country: "UK", a: .travelSpot, sight("1", "Lume Hill", country: "PT")).isEmpty)
        #expect(try await suggested("Viewpoint 2", city: nil, a: .travelSpot, sight("1", "Viewpoint 2")).isEmpty) // nothing says which country
        #expect(try await suggested("Lume Rock", city: nil, country: "Norway", a: .travelSpot, sight("1", "Lume Rock", city: nil)) == ["1"])
        #expect(try await suggested("Secret Beach", city: nil, country: "Norway", a: .travelSpot, sight("1", "Secret Beach"), sight("2", "Secret Beach", at: 5)).isEmpty)
    }

    @Test func offersAFewBranchesAndTheOneInTheRightNeighbourhood() async throws {
        let branches = (1...4).map { food("\($0)", "Lumo \($0)", at: 1 + Double($0) / 100, address: "\($0) Street, \($0 == 3 ? "Dock, " : "")Leeds") }
        #expect(try await suggested("Lumo", branches[0], branches[1]) == ["1", "2"])
        #expect(try await suggested("Lumo", branches[0], branches[1], branches[2], branches[3]).isEmpty) // a guess at best
        #expect(try await suggested("Lumo", area: "Dock", branches[0], branches[1], branches[2], branches[3]) == ["3"])
        let dock = spot("d", "Dock", at: 1.045), middles = ["Dock, Leeds": dock, "Leeds": spot("c", "Leeds", at: 1)]
        #expect(try await suggested("Lumo", area: "Dock", branches[0], branches[3], middles: middles) == ["4"]) // the other is too far
        #expect(try await suggested("Lumo", branches[0], food("5", "Lumo House", at: 1.0101)) == ["1"]) // the same one twice
    }

    @Test func anAddressSaysWhichOneToAskAbout() async throws {
        let branches = (1...4).map { food("\($0)", "Lumo \($0)", at: 1 + Double($0) / 100, address: "\($0 * 11) \($0 == 4 ? "Mill Lane" : "Dock Street"), Leeds") }
        #expect(try await suggested("Lumo Bar", on: "33 Dock St", branches[0], branches[1], branches[2], branches[3]) == ["3"])
        #expect(try await suggested("Lumo Bar", on: "Dock Street", branches[0], branches[1], branches[3]) == ["1", "2"]) // the other is surely elsewhere
        #expect(try await suggested("Lumo Bar", on: "9 Quay Road", branches[0], branches[1]).isEmpty)
        #expect(try await suggested("Lumo Kitchen", on: "33 Dock Street", food("1", "Lumo", address: "33 Dock Street, Leeds")) == ["1"])
        #expect(try await suggested("Lumo Kitchen", food("1", "Lumo", address: "33 Dock Street, Leeds")).isEmpty) // without the address that could be another
        #expect(try await suggested("Olive", on: "33 Dock Street", branches[2]).isEmpty) // someone else's, in the same house
        #expect(try await suggested("Lumo Bar", on: "33 Dock Street", food("1", "Lumo", address: "Leeds"), food("2", "Lumo House", at: 1.1)) == ["1", "2"]) // Apple doesn't say
    }
}

@MainActor struct SavedMapTests {
    private var clock = Clock()
    private final class Clock { var now = Date(timeIntervalSince1970: 0), waits: [Int] = [] }

    private func place(_ name: String, city: String? = "Leeds", id: String? = nil) -> String {
        #"{"name":"\#(name)","source":"creator"\#(city.map { #","city":{"value":"\#($0)","source":"creator"}"# } ?? "")\#(id.map { #","apple_place_id":"\#($0)""# } ?? "")}"#
    }
    private func holding(_ places: String..., state: String = "read") -> String { #""places":[\#(places.joined(separator: ","))],"state":"\#(state)""# }

    private func made(_ apple: FakeAppleMap, _ pages: [String]..., more: [FakeServer.Answer] = []) async throws -> (SavedMap, SavesList) {
        let answers = pages.enumerated().map { i, saves in FakeServer.Answer.ok(#"{"saves":[\#(saves.joined(separator: ","))]\#(i < pages.count - 1 ? #","next":"n\#(i)""# : "")}"#) }
        let list = SavesList(session: FakeServer(answers + more).session().0)
        let map = SavedMap(in: list, apple: apple, now: { [clock] in clock.now }, pause: { [clock] seconds in
            clock.waits.append(Int(seconds))
            clock.now += seconds
        })
        try await map.load()
        return (map, list)
    }

    @Test func showsEveryPlaceOfEverySaveByCategoryAndCity() async throws {
        let apple = FakeAppleMap()
        for (name, city) in [("Bao", "Leeds"), ("Lume", "Porto")] { apple.results["\(name), \(city)"] = [spot(name, name, city: city)] }
        let (map, _) = try await made(apple, [save("a", holding(place("Bao"), place("Nowhere"))), save("r", holding(place("Soon"), state: "reading"))], [save("b", holding(place("Lume", city: "Porto")), category: "travel_spot"), save("c", holding(place("Bao", city: "leeds")))])
        #expect(map.waiting(.init()) == 4 && map.missing(.init()).isEmpty && map.categories == [.foodPlace, .travelSpot] && map.cities == ["Leeds", "Porto"])
        apple.results["Bao, leeds"] = apple.results["Bao, Leeds"]
        try await map.lookUp(.init())
        #expect(map.waiting(.init()) == 0 && map.missing(.init()).map(\.place.name) == ["Nowhere"])
        #expect(map.pins(.init()).map(\.id) == ["Bao", "Lume"])
        #expect(map.pins(.init())[0].entries.map(\.save.id) == ["a", "c"]) // two saves, one spot
        #expect(map.pins(.init(category: .travelSpot)).map(\.id) == ["Lume"])
        #expect(map.pins(.init(city: "Leeds")).map(\.id) == ["Bao"] && map.missing(.init(city: "Porto")).isEmpty)
        #expect(map.pins(.init()).allSatisfy { !$0.isPicked })
    }

    /// The server says which city it's usually called.
    @Test func citiesThatBelongTogetherAreOneInTheFilter() async throws {
        func inCity(_ name: String, _ city: String, _ usual: String? = nil) -> String { String(place(name, city: city).dropLast()) + (usual.map { #","usual_city":"\#($0)"}"# } ?? "}") }
        let (map, list) = try await made(FakeAppleMap(), [save("a", holding(inCity("Bao", "City of London", "London"))), save("b", holding(inCity("Lume", "London"), inCity("Casa", "Lisboa", "Lisbon")))], more: [.json(204, "")])
        #expect(map.cities == ["London", "Lisboa"]) // the name they gave it, as long as it's only one
        #expect(map.entries(.init(city: "London")).map(\.place.name) == ["Bao", "Lume"])
        #expect(map.entries(.init(city: "Lisboa")).map(\.place.name) == ["Casa"] && map.entries(.init(city: "Lisbon")).count == 1)
        #expect(map.entries[0].place.city?.value == "City of London")
        let bao = map.entries[0]
        try await list.correctCity(bao.save, bao.place, "Leeds")
        #expect(map.cities == ["Leeds", "Lisboa", "London"])
    }

    @Test func sayingItIsThisOneNeedsNoOtherLookAndCanBeTakenBack() async throws {
        let apple = FakeAppleMap()
        apple.results["Bao, Leeds"] = [spot("I1", "Bao", city: "Leeds")]
        let (map, list) = try await made(apple, [save("a", holding(place("Bao")))], more: [.json(204, ""), .json(204, "")])
        try await map.lookUp(.init())
        let pin = try #require(map.pins(.init()).first)
        try await list.confirmPlace(pin.entry.save, pin.entry.place, applePlaceID: pin.id)
        #expect(map.pins(.init()).first?.isPicked == true && map.waiting(.init()) == 0)
        try await list.takeBack()
        #expect(map.pins(.init()).first?.isPicked == false && apple.asked == ["Bao, Leeds"])
    }

    @Test func aSuggestionIsOnlyAQuestionUntilTheySayYes() async throws {
        let apple = FakeAppleMap()
        apple.results["Lumo, Leeds"] = [spot("I1", "Lumo One", city: "Leeds", at: 1), spot("I2", "Lumo Two", city: "Leeds", at: 1.1)]
        let server = FakeServer([.ok(#"{"saves":[\#(save("a", holding(place("Lumo"), place("Nowhere"))))]}"#), .json(204, ""), .json(204, "")]), session = server.session().0
        let list = SavesList(session: session), map = SavedMap(in: list, apple: apple)
        try await map.load()
        #expect(map.missing(.init()).isEmpty)
        try await map.lookUp(.init())
        let (lumo, nowhere) = (map.missing(.init())[0], map.missing(.init())[1])
        #expect(map.suggestions(for: lumo).map(\.id) == ["I1", "I2"] && map.suggestions(for: nowhere).isEmpty)
        #expect(map.pins(.init()).isEmpty && !map.isOnMap(lumo.save, lumo.place) && lumo.place.applePlaceId == nil)
        #expect(server.seen.count == 1) // only the saves

        try await list.confirmPlace(lumo.save, lumo.place, applePlaceID: "I2")
        #expect(map.pins(.init()).map(\.id) == ["I2"] && map.pins(.init())[0].entry.place.name == "Lumo" && map.missing(.init()).map(\.place.name) == ["Nowhere"])
        try await list.takeBack()
        #expect(map.pins(.init()).isEmpty && map.suggestions(for: map.missing(.init())[0]).map(\.id) == ["I1", "I2"])
        #expect(apple.asked.filter { !$0.hasPrefix("city") } == ["Lumo, Leeds", "Nowhere, Leeds"]) // no look-up for any of it
    }

    @Test func showsAPlaceOnTheMapAndLooksItUpFirst() async throws {
        let apple = FakeAppleMap()
        apple.spots["I1"] = spot("I1", "Lume")
        apple.spots["I3"] = spot("I3", "Casa")
        apple.results["Bao, Leeds"] = [spot("I2", "Bao", city: "Leeds")]
        let (map, list) = try await made(apple, [save("a", holding(place("Casa", id: "I3"), place("Lume", id: "I1"), place("Bao"), place("Gone", id: "I9")))])
        let a = try #require(list.latest("a"))
        #expect(a.places.map { map.isOnMap(a, $0) } == [true, true, false, true] && map.shown == nil && apple.asked.isEmpty)
        map.show(a, a.places[1])
        #expect(map.shown == .looking)
        try await map.lookUp(.init())
        #expect(apple.asked.first == "I1" && map.shown == .at("I1"))
        #expect(a.places.map { map.isOnMap(a, $0) } == [true, true, true, false]) // found by its name, and gone from Apple's map
        map.show(a, a.places[3])
        #expect(map.shown == .gone)
        map.stopShowing()
        #expect(map.shown == nil)
    }

    @Test func aSavesOwnPageLooksUpOnlyItsPlaces() async throws {
        let apple = FakeAppleMap()
        for name in ["Bao", "Lume"] { apple.results["\(name), Leeds"] = [spot(name, name, city: "Leeds")] }
        let (map, list) = try await made(apple, [save("a", holding(place("Bao"), place("Nowhere"))), save("b", holding(place("Lume")))])
        let a = try #require(list.latest("a"))
        #expect(map.spot(a, a.places[0]) == nil && !map.isMissing(a, a.places[1]))
        try await map.lookUp(a)
        #expect(map.spot(a, a.places[0])?.id == "Bao" && map.spot(a, a.places[1]) == nil && map.isMissing(a, a.places[1]) && !map.isMissing(a, a.places[0]))
        #expect(apple.asked == ["Bao, Leeds", "Nowhere, Leeds"] && map.waiting(.init()) == 1)
        try await map.lookUp(a)
        #expect(apple.asked.count == 2) // known now, also on the Map tab
    }

    /// Whether it's this spot is another question than whether it's this place.
    @Test func onlyAGuessedNameSaysProbably() async throws {
        let apple = FakeAppleMap()
        for name in ["Bao", "Lume", "Casa"] { apple.results["\(name), Leeds"] = [spot(name, name, city: "Leeds")] }
        let guess = place("Lume").replacing(#""source":"creator","city""#, with: #""source":"estimated","city""#)
        let (map, list) = try await made(apple, [save("a", holding(place("Bao"))), save("b", holding(guess)), save("c", holding(guess.replacing("Lume", with: "Casa"))), save("d", holding(place("Casa")))], more: [.json(204, "")])
        try await map.lookUp(.init())
        #expect(map.pins(.init()).map(\.entry.place.headline) == ["Bao", "Probably Lume", "Casa"]) // someone was sure about Casa
        let lume = try #require(list.latest("b"))
        try await list.confirmPlace(lume, lume.places[0]) // on the save page
        #expect(map.pins(.init()).map(\.entry.place.headline) == ["Bao", "Lume", "Casa"])
        #expect(map.pins(.init()).allSatisfy { !$0.isPicked }) // the spot may still be asked about
    }

    @Test func pickingOneFromTheListPutsItOnTheMap() async throws {
        let apple = FakeAppleMap()
        apple.spots["I2"] = spot("I2", "Bao House")
        let (map, list) = try await made(apple, [save("a", holding(place("Bao"), place("Lume")))], more: [.json(204, "")])
        try await map.lookUp(.init())
        let missing = try #require(map.missing(.init()).first)
        try await list.correctPlace(missing.save, missing.place, name: "Bao", city: "Leeds", applePlaceID: "I2")
        #expect(map.waiting(.init()) == 1)
        try await map.lookUp(.init())
        #expect(map.pins(.init()).map(\.id) == ["I2"] && map.missing(.init()).map(\.place.name) == ["Lume"])
    }

    @Test func goesGentlyAndStartsWithWhatIsOnScreen() async throws {
        let apple = FakeAppleMap()
        apple.spots["I1"] = spot("I1", "Picked")
        let many = (0..<65).map { save("\($0)", holding(place("Place \($0)", city: $0 == 50 ? "Porto" : "Leeds", id: $0 == 40 ? "I1" : nil))) }
        let (map, _) = try await made(apple, many)
        try await map.lookUp(.init(city: "Porto"))
        #expect(apple.asked == ["Place 50, Porto"]) // nothing that isn't shown
        try await map.lookUp(.init())
        #expect(apple.asked.prefix(3) == ["Place 50, Porto", "I1", "Place 0, Leeds"])
        #expect(apple.asked.count == 65 && clock.waits == [60, 60] && !map.isWaiting)
    }

    @Test func theSecondSearchCountsToo() async throws {
        let apple = FakeAppleMap()
        let inDock = (0..<20).map { save("\($0)", holding(#"{"name":"Place \#($0)","source":"creator","area":{"value":"Dock","source":"creator"},"city":{"value":"Leeds","source":"creator"}}"#)) }
        let (map, _) = try await made(apple, inDock)
        try await map.lookUp(.init())
        #expect(apple.asked.count == 40 && clock.waits == [60] && map.missing(.init()).count == 20)
    }

    @Test func waitsWhenAppleSaysTooManyAndGoesOnLaterWhenItCannotBeReached() async throws {
        let apple = FakeAppleMap()
        apple.results["Bao, Leeds"] = [spot("I1", "Bao", city: "Leeds")]
        let (map, _) = try await made(apple, [save("a", holding(place("Bao")))])
        apple.fails = URLError(.notConnectedToInternet)
        await #expect(throws: URLError.self) { try await map.lookUp(.init()) }
        #expect(map.waiting(.init()) == 1 && map.missing(.init()).isEmpty)
        apple.fails = AppleMapError.tooMany
        try await map.lookUp(.init())
        #expect(map.pins(.init()).count == 1 && clock.waits == [60])
    }

    /// Apple gives the same answer for an ID that is gone and for too many at once.
    @Test func aPickedPlaceIsOnlyGoneWhenAppleSaysSoTwice() async throws {
        let apple = FakeAppleMap()
        for id in ["I1", "I2"] { apple.spots[id] = spot(id, id) }
        apple.tooSoon = 1..<3
        let (map, _) = try await made(apple, [save("a", holding(place("One", id: "I1"), place("Two", id: "I2"), place("Gone", id: "I3")))])
        try await map.lookUp(.init())
        #expect(map.pins(.init()).map(\.id) == ["I1", "I2"] && map.missing(.init()).map(\.place.name) == ["Gone"])
        #expect(apple.asked == ["I1", "I2", "I3", "I2", "I3"] && clock.waits == [60])
    }
}

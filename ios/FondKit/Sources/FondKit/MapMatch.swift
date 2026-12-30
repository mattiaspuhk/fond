import CoreLocation
import Foundation
import MapKit

/// A place on Apple's map. Its terms allow keeping the ID and nothing else, so the rest only ever stays in memory.
public struct Spot: Identifiable {
    public let id: String
    let name: String
    let city: String?
    /// What the city is part of, such as Tokyo for a place in Shibuya.
    let within: [String]
    /// "GB"
    let country: String?
    /// Street and number, and usually the city.
    var address: String?
    let isFood: Bool
    /// Something to see, or Apple doesn't say what it is. Never a restaurant, hotel or shop.
    let isSight: Bool
    let location: CLLocation
    /// Of a city or a neighbourhood, in meters.
    var radius: CLLocationDistance = 0
    /// All of it on one line, also with what the short one leaves out, such as a part of the city.
    var fullAddress: String?
    /// False when Apple doesn't say what it is.
    var hasKind = true
    /// Or a temple. Not among the sights, because Apple also has small ones by the name of a famous one.
    var isChurch = false
    /// For Apple's own card and nothing else. nil only in tests.
    public let item: MKMapItem?

    public var coordinate: CLLocationCoordinate2D { location.coordinate }
}

/// A saved place, as far as it matters for finding it on the map.
struct Wanted: Hashable {
    /// Set once someone picked it on the map. Then the rest doesn't matter.
    var placeID: String?
    let name: String
    /// Street and number, from a web page.
    let address: String?
    /// Only when the creator or the person said so.
    let area: String?
    let city: String?
    let country: String?
    let isFood: Bool

    init(_ place: Place, in category: Category) {
        placeID = place.applePlaceId
        (name, address) = (place.name, place.address?.value)
        area = place.area?.source == .estimated ? nil : place.area?.value
        (city, country) = (place.city?.value, place.country?.value)
        isFood = category == .foodPlace
    }

    var searchWords: String { Self.joined(name, address ?? area, city ?? country) }
    private static func joined(_ parts: String?...) -> String { parts.compactMap(\.self).joined(separator: ", ") }

    // MARK: Looking for it

    /// Where it is on Apple's map, or nil when that isn't sure. Apple often finds nothing, or something else, with a neighbourhood
    /// or an address in the search, so then it's asked again without.
    /// - Parameter middle: of a city or a neighbourhood. Only asked for when a name fits.
    @MainActor func find(search: (String) async throws -> [Spot], middle: (String) async throws -> Spot?) async throws -> Spot? {
        let first = try await search(searchWords)
        if let found = try await match(in: first, middle: middle) { return found }
        guard address != nil || area != nil, let city else { return nil }
        let second = try await search(Self.joined(name, city))
        guard let found = try await match(in: second, middle: middle) else { return nil }
        if compare(found) == .same { return found }
        if try await neighbourhood(middle) != nil { return found }
        // Nothing says that this one is the right branch, so there mustn't be another that could be meant.
        let name = Set(Self.words(name))
        return (first + second).contains { name.isSubset(of: Self.words($0.name)) && compare($0) != .other && $0.location.distance(from: found.location) >= Self.samePlace } ? nil : found
    }

    // MARK: Is it the same place?

    /// How far a place may be from the middle of a city that Apple calls something else, such as København K for Copenhagen.
    static let nearby: CLLocationDistance = 5000
    /// The same place is sometimes on the map twice.
    static let samePlace: CLLocationDistance = 150

    /// The one result that has this name and is in this city and neighbourhood. nil when there's none, and also when there are
    /// several, because then only the person knows which branch it is. Apple's own order says nothing: its first result was
    /// wrong in half of our first tests.
    @MainActor func match(in spots: [Spot], middle: (String) async throws -> Spot?) async throws -> Spot? {
        let named = spots.compactMap { spot in isInAnotherCountry(spot) ? nil : nameFit(spot).map { (spot: spot, fit: $0) } }
        guard !named.isEmpty else { return nil }
        var there: [(spot: Spot, fit: NameFit)]
        if let around = try await neighbourhood(middle) {
            there = named.filter { $0.spot.location.distance(from: around.location) <= Self.reach(around) }
        } else {
            there = named.filter { isInTown($0.spot, $0.fit) }
            if there.isEmpty, city != nil, let middle = try await middle(town) {
                there = named.filter { $0.spot.country == middle.country && $0.spot.location.distance(from: middle.location) <= Self.nearby }
            }
        }
        let atAddress = there.filter { compare($0.spot) == .same }
        there = atAddress.isEmpty ? there.filter { compare($0.spot) != .other } : atAddress
        let exact = there.filter { $0.fit == .exact }
        let best = (exact.isEmpty ? there : exact).map(\.spot)
        guard let first = best.first, best.allSatisfy({ $0.location.distance(from: first.location) < Self.samePlace }) else { return nil }
        return first
    }

    enum Address { case same, other, unclear }

    /// Never looked up: Apple finds "7 Boundary Street, London" 18 km away in Erith. The one on its map is written in its own
    /// way, such as "12 Saint Martin's Lane" for "12 Upper St. Martin's Lane", so a number and most of the street are enough.
    /// other: neither fits. When only one does, that says nothing.
    func compare(_ spot: Spot) -> Address {
        guard let address, let theirs = spot.address else { return .unclear }
        let place = Set([city, country, spot.city].compactMap(\.self).flatMap(Self.words))
        func parts(_ address: String) -> (numbers: Set<String>, street: [String]) {
            let words = Self.words(address).filter { !place.contains($0) }
            let numbers = words.filter { $0.wholeMatch(of: /[0-9]+[a-z]?/) != nil }
            return (Set(numbers), words.filter { !numbers.contains($0) })
        }
        let (mine, there) = (parts(address), parts(theirs))
        if there.numbers.isEmpty, there.street.isEmpty { return .unclear } // only "Lisbon", as for many sights
        let (short, long) = mine.street.count < there.street.count ? (mine.street, there.street) : (there.street, mine.street)
        // "St" is "Street", and "E" is "East".
        let shared = short.count { word in long.contains { $0.hasPrefix(word) || word.hasPrefix($0) } }
        let isStreet = shared * 2 > short.count, isNumber = !mine.numbers.isDisjoint(with: there.numbers)
        return isStreet && isNumber ? .same : isStreet || isNumber ? .unclear : .other
    }

    var town: String { Self.joined(city, country) }

    /// How far from its middle a neighbourhood goes. For a street Apple says 70 meters. For a borough it's a circle around all of it,
    /// which can hold half the city.
    static func reach(_ neighbourhood: Spot) -> CLLocationDistance { min(max(neighbourhood.radius, 1000), 3000) }

    /// nil when Apple doesn't know it. It then gives something else, such as the city, a street that sounds like it, or the same name far away.
    @MainActor func neighbourhood(_ middle: (String) async throws -> Spot?) async throws -> Spot? {
        guard let area, city != nil, let around = try await middle(Self.joined(area, town)), Self.words(around.name) == Self.words(area),
              let center = try await middle(town), around.location.distance(from: center.location) < 20_000 else { return nil }
        return around
    }

    enum NameFit { case exact, close }

    /// close: one name is the other plus words that only say where it is, as in "Bao" and "Bao Soho". Only for food, because
    /// "Alhambra Granada" can be a shop. And never a word such as "bakery", which can be another place of the same people.
    /// At the same address the other words don't matter: "Bao" there is "Bao Borough".
    func nameFit(_ spot: Spot) -> NameFit? {
        let (mine, theirs) = (Self.words(name), Self.words(spot.name))
        guard !mine.isEmpty, !theirs.isEmpty else { return nil }
        // Apple says "Lake Bled, Slovenia".
        let land = Set(country.map(Self.words) ?? [])
        if mine == theirs || mine == theirs.filter({ !land.contains($0) }) { return .exact }
        guard isFood, spot.isFood else { return nil }
        let (short, long) = mine.count < theirs.count ? (mine, theirs) : (theirs, mine)
        var extra: [String] = [], rest = short[...]
        for word in long { if word == rest.first { rest.removeFirst() } else { extra.append(word) } }
        let harmless = Set([area, city, country, spot.city].compactMap(\.self).flatMap(Self.words)).union(spot.within.flatMap(Self.words)).union(["restaurant", "restaurante", "ristorante"])
        return rest.isEmpty && (harmless.isSuperset(of: extra) || compare(spot) == .same) ? .close : nil
    }

    func isInTown(_ spot: Spot, _ fit: NameFit) -> Bool {
        if let city { return ([spot.city].compactMap(\.self) + spot.within).contains { Self.words($0) == Self.words(city) } }
        // A lake or a mountain often has no city. A restaurant's name is too common for that, and one can be called "Black Lake".
        return !isFood && spot.isSight && fit == .exact && country.flatMap(Self.code) != nil && !isInAnotherCountry(spot)
    }

    private func isInAnotherCountry(_ spot: Spot) -> Bool {
        guard let mine = country.flatMap(Self.code) else { return false }
        return mine != spot.country
    }

    static func words(_ text: String) -> [String] {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
            .replacing(/['’‘`´]/, with: "")
            .split { !$0.isLetter && !$0.isNumber }.map(String.init).filter { $0 != "the" }
    }

    static func code(_ country: String) -> String? { codes[words(country)] }

    private static let codes: [[String]: String] = {
        var codes = ["uk": "GB", "england": "GB", "scotland": "GB", "wales": "GB", "northern ireland": "GB", "usa": "US", "us": "US", "united states of america": "US", "korea": "KR", "czech republic": "CZ", "turkey": "TR"]
            .reduce(into: [:]) { $0[words($1.key)] = $1.value }
        for region in Locale.Region.isoRegions {
            for locale in [Locale(identifier: "en"), .current] { if let name = locale.localizedString(forRegionCode: region.identifier) { codes[words(name)] = region.identifier } }
        }
        return codes
    }()
}

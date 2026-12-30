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
    let isFood: Bool
    /// Something to see, or Apple doesn't say what it is. Never a restaurant, hotel or shop.
    let isSight: Bool
    let location: CLLocation
    /// For Apple's own card and nothing else. nil only in tests.
    public let item: MKMapItem?

    public var coordinate: CLLocationCoordinate2D { location.coordinate }
}

/// A saved place, as far as it matters for finding it on the map.
struct Wanted: Hashable {
    /// Set once someone picked it on the map. Then the rest doesn't matter.
    var placeID: String?
    let name: String
    /// Only when the creator or the person said so.
    let area: String?
    let city: String?
    let country: String?
    let isFood: Bool

    init(_ place: Place, in category: Category) {
        placeID = place.applePlaceId
        name = place.name
        area = place.area?.source == .estimated ? nil : place.area?.value
        (city, country) = (place.city?.value, place.country?.value)
        isFood = category == .foodPlace
    }

    var searchWords: String { [name, area, city ?? country].compactMap(\.self).joined(separator: ", ") }

    // MARK: Is it the same place?

    /// How far a place may be from the middle of a city that Apple calls something else, such as København K for Copenhagen.
    static let nearby: CLLocationDistance = 5000

    /// The one result that has both this name and this city. nil when there's none, and also when there are several,
    /// because then only the person knows which branch it is. Apple's own order says nothing: its first result was
    /// wrong in half of our first tests.
    /// - Parameter middle: of the city. Only asked for when a name fits and its city is called something else.
    @MainActor func match(in spots: [Spot], middle: () async throws -> Spot?) async throws -> Spot? {
        var inTown: [(spot: Spot, fit: NameFit)] = []
        var elsewhere: [(spot: Spot, fit: NameFit)] = []
        for spot in spots {
            guard let fit = nameFit(spot), !isInAnotherCountry(spot) else { continue }
            if isInTown(spot, fit) { inTown.append((spot, fit)) } else if city != nil { elsewhere.append((spot, fit)) }
        }
        if inTown.isEmpty, !elsewhere.isEmpty, let middle = try await middle() {
            inTown = elsewhere.filter { $0.spot.country == middle.country && $0.spot.location.distance(from: middle.location) <= Self.nearby }
        }
        let exact = inTown.filter { $0.fit == .exact }
        let best = (exact.isEmpty ? inTown : exact).map(\.spot)
        // The same place is sometimes on the map twice.
        guard let first = best.first, best.allSatisfy({ $0.location.distance(from: first.location) < 150 }) else { return nil }
        return first
    }

    enum NameFit { case exact, close }

    /// close: one name is the other plus words that only say where it is, as in "Bao" and "Bao Soho". Only for food, because
    /// "Alhambra Granada" can be a shop. And never a word such as "bakery", which can be another place of the same people.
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
        return rest.isEmpty && harmless.isSuperset(of: extra) ? .close : nil
    }

    private func isInTown(_ spot: Spot, _ fit: NameFit) -> Bool {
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

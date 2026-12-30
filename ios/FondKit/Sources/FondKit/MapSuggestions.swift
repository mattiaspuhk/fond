import CoreLocation
import Foundation

/// What to ask "Is it this one?" about, when Apple's answers hold nothing that is surely the same place.
/// A guess about a guess, so it's only ever a question: nothing here may become a pin until the person says yes.
extension Wanted {
    /// More than this is no help, and then they'd rather search.
    static let mostSuggested = 3

    /// The likely ones, best first. Empty when none is.
    /// - Parameter middle: of a city or a neighbourhood. Only asked for when a name fits.
    @MainActor func suggestions(in spots: [Spot], middle: (String) async throws -> Spot?) async throws -> [Spot] {
        var seen: Set<Spot.ID> = []
        // Another branch than the one at the address is no question.
        let spots = spots.filter { seen.insert($0.id).inserted && compare($0) != .other }
        let fitting = spots.filter { isRightKind($0) && soundsLike($0) }
        // Apple found one sight, and calls it nothing but what it is: "Lisbon Castle" for Castelo de São Jorge.
        let sights = spots.filter { isRightKind($0) }
        let lone = fitting.isEmpty && !isFood && sights.count == 1 ? sights.filter(isDescribed) : []
        var likely: [Spot] = []
        for spot in fitting + lone where try await isThere(spot, middle) { likely.append(spot) }
        let atAddress = likely.filter { compare($0) == .same }
        if !atAddress.isEmpty { likely = atAddress }
        // Without a city, anything that goes by this name could be meant.
        if city == nil, likely.count != 1 || spots.count(where: { Self.words($0.name) == Self.words(name) }) > 1 { return [] }

        let here = area.map { area in likely.filter { $0.mentions(area) } } ?? []
        var chosen: [Spot] = []
        for spot in here.isEmpty ? likely : here where chosen.allSatisfy({ $0.location.distance(from: spot.location) >= Self.samePlace }) { chosen.append(spot) }
        // Any of a chain's branches in a city would be a wild guess.
        if chosen.count > Self.mostSuggested, here.isEmpty, try await neighbourhood(middle) == nil { return [] }
        return Array(chosen.prefix(Self.mostSuggested))
    }

    private func isRightKind(_ spot: Spot) -> Bool {
        // Apple calls some food halls a shop.
        isFood ? spot.isFood || Self.words(spot.name).contains { Self.kindOf[$0] == Self.market } : spot.isSight || spot.isChurch
    }

    // MARK: Is it there?

    @MainActor private func isThere(_ spot: Spot, _ middle: (String) async throws -> Spot?) async throws -> Bool {
        // Apple doesn't say it for every mountain.
        if let mine = country.flatMap(Self.code), let its = spot.country, mine != its { return false }
        guard city != nil else { return !isFood && country.flatMap(Self.code) != nil }
        // On the street they named, however far that goes.
        if let area, spot.mentions(area), isInTown(spot, .exact) { return true }
        if let around = try await neighbourhood(middle) { return spot.location.distance(from: around.location) <= Self.reach(around) }
        if isInTown(spot, .exact) { return true }
        guard let middle = try await middle(town), spot.country == middle.country else { return false }
        return spot.location.distance(from: middle.location) <= min(max(middle.radius, Self.nearby), 20_000)
    }

    // MARK: Could it be called that?

    private func soundsLike(_ spot: Spot) -> Bool {
        let (mine, theirs) = (Self.apart(name), Self.apart(spot.name))
        if Self.initials(theirs) == mine || Self.initials(mine) == theirs { return true }
        let my = telling(mine)
        let its = Set(([spot.city].compactMap(\.self) + spot.within).flatMap(Self.words)).subtracting(my)
        let their = telling(theirs).filter { !its.contains($0) }
        guard !my.isEmpty, !their.isEmpty else { return false }
        if compare(spot) == .same, Self.isAll(my, in: their) || Self.isAll(their, in: my) { return true }
        let (myKinds, theirKinds) = (Self.kinds(mine), Self.kinds(theirs))
        if isFood {
            // "Da Enzo" for Da Enzo al 29, which is at number 29.
            let address = Set(spot.fullAddress.map(Self.words) ?? [])
            // A bakery with the name of a restaurant is often another place of the same people.
            let left = my.filter { !address.contains($0) }
            return (left.isEmpty ? Self.isAll(their, in: my) : Self.isAll(left, in: their)) && (myKinds.contains(Self.bakery) || !theirKinds.contains(Self.bakery))
        }
        // Pena Park isn't Pena Palace.
        if !myKinds.isEmpty, !theirKinds.isEmpty, myKinds.isDisjoint(with: theirKinds) { return false }
        // Without a kind it can be a clinic or a walking tour that's named after it. And without a city it can be anywhere.
        if !spot.hasKind || city == nil { return Self.isAll(my, in: their) && Self.isAll(their, in: my) }
        return Self.isAll(my, in: their) || Self.isAll(their, in: my)
    }

    private func isDescribed(_ spot: Spot) -> Bool {
        let theirs = Self.apart(spot.name)
        let kinds = Self.kinds(theirs)
        return telling(theirs).isEmpty && !kinds.isEmpty && kinds.isSubset(of: Self.kinds(Self.apart(name)))
    }

    /// "Vasamuseet" is "vasa museet".
    private static func apart(_ name: String) -> [String] {
        words(name).flatMap { word in
            let end = word.indices.dropFirst(3).first { word[$0...].count >= 5 && kindOf[String(word[$0...])] != nil }
            return end.map { [String(word[..<$0]), String(word[$0...])] } ?? [word]
        }
    }

    /// The words that tell it from others: not where it is, not what it is, and not "of".
    private func telling(_ words: [String]) -> [String] {
        let place = Set([area, city, country].compactMap(\.self).flatMap(Self.words))
        // A restaurant can be called the Golden Temple.
        func isKind(_ word: String) -> Bool { Self.kindOf[word].map { !isFood || $0 == Self.market || $0 == Self.bakery } ?? false }
        return words.filter { !place.contains($0) && !isKind($0) && !Self.fillers.contains($0) }
    }

    /// Also "TimeOut" for "Time Out", and "Kadrioru" for "Kadriorg".
    private static func isAll(_ some: [String], in others: [String]) -> Bool {
        some.allSatisfy { word in others.contains { isAlike(word, $0) } } || others.contains(some.joined()) || some == [others.joined()]
    }

    private static func isAlike(_ one: String, _ other: String) -> Bool {
        if one == other || [["st", "street"], ["st", "saint"]].contains([one, other].sorted { $0.count < $1.count }) { return true }
        guard min(one.count, other.count) >= 6 else { return false }
        return other.difference(from: one).insertions.count <= 1 && one.difference(from: other).insertions.count <= 1
    }

    /// MAAT for the Museum of Art, Architecture and Technology.
    private static func initials(_ words: [String]) -> [String]? {
        let letters = words.filter { !fillers.contains($0) }.compactMap(\.first)
        return letters.count >= 3 ? [String(letters)] : nil
    }

    private static func kinds(_ words: [String]) -> Set<Int> { Set(words.compactMap { kindOf[$0] }) }

    private static let (bakery, market) = (0, 1)
    /// What a place is, in the languages that come up most.
    private static let kindOf: [String: Int] = [
        "bakery boulangerie patisserie forno panificio pasticceria padaria panaderia konditorei shop store",
        "market mercado mercato mercat marche markt",
        "castle castelo castillo castello castell chateau schloss burg slot slottet slott kasteel hrad loss fortress fortaleza fort",
        "palace palacio palazzo palais palau palast paleis alcazar",
        "museum museums museo museu musee museet muzeum muuseum gallery galleries galeria galleria galerie",
        "church cathedral basilica chapel iglesia igreja esglesia chiesa eglise kirche kirke kyrka kirkko kirik catedral cathedrale basilique dom duomo temple shrine",
        "monastery mosteiro monasterio monastero monastere abbey abadia abbazia abbaye convent convento kloster",
        "park parks parc parque parco garden gardens jardim jardin jardins giardino giardini garten",
        "tower torre turm toren torn tarn", "bridge ponte pont puente brucke bron broen", "beach praia playa plage spiaggia", "lake lago lac",
        "viewpoint miradouro mirador lookout", "square piazza plaza praca placa", "fountain fontana fonte fuente fontaine",
        "lift elevator elevador ascensor funicular", "waterfall falls cascata cascada cascade", "gate porta puerta porte", "island ilha isla isola ile",
        "theatre theater teatro teatre", "library biblioteca bibliotheque bibliothek", "house casa maison haus",
    ].enumerated().reduce(into: [:]) { all, kind in for word in kind.element.split(separator: " ") { all[String(word)] = kind.offset } }

    private static let fillers = Set("of and at in on by al de do da dos das del della di du des la le les el los las il lo der die das am im und et e y a o i no national nacional nazionale cafe coffee caffe bar restaurant restaurante ristorante pizzeria trattoria osteria brasserie bistro bistrot taverna taberna tavern kohvik".split(separator: " ").map(String.init))
}

private extension Spot {
    /// "Manteigaria - Fábrica de Pastéis de Nata - Chiado" is the one in Chiado.
    func mentions(_ area: String) -> Bool {
        let (area, all) = (Wanted.words(area), [name, fullAddress].compactMap(\.self).map(Wanted.words))
        return !area.isEmpty && all.contains { words in words.indices.contains { words[$0...].starts(with: area) } }
    }
}

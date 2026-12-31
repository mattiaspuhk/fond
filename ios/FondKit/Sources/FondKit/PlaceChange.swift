import Foundation

/// Putting a place right, roughly as the server does it. What someone says is theirs, never the creator's.
extension Place {
    /// What the server knows this place by. Different for every place in a save.
    public var foundAs: String { foundName ?? name }

    private var isPutRight: Bool { source == .user || applePlaceId != nil || city?.source == .user }

    func corrected(_ change: PlaceChange) -> Place {
        var place = self
        let hadCity = city
        var isSameTown = hadCity.flatMap { had in change.city.map(had.value.isSameWord) } ?? false
        if let theirs = change.name {
            // Only saying that it is this one says nothing new about where.
            if theirs.isSameWord(as: name), hadCity == nil, change.city == nil { isSameTown = true }
            let saysTheSame = source != .estimated && theirs.isSameWord(as: name)
            if !saysTheSame { (place.name, place.source) = (theirs, .user) }
            if !theirs.isSameWord(as: name) { place.address = nil } // another place is somewhere else
            place.confirmed = nil
            place.applePlaceId = change.applePlaceId
        }
        place.city = change.city.map { theirs in
            if let hadCity, hadCity.source != .estimated, hadCity.value.isSameWord(as: theirs) { return hadCity }
            return Components.Schemas.Detail(value: theirs, source: .user)
        }
        if !isSameTown { place.usualCity = nil }
        if area?.source == .estimated { place.area = nil }
        // A guessed country belongs to the city Fond had in mind.
        if country?.source == .estimated, !isSameTown { place.country = nil }
        place.foundName = change.foundName
        return place
    }

    /// What to send so that the server shows this place as it is here. Only what it goes by when nobody has put it right.
    var asChange: PlaceChange {
        guard isPutRight else { return PlaceChange(foundName: foundAs) }
        let isPicked = source == .user || applePlaceId != nil
        return PlaceChange(foundName: foundAs, name: isPicked ? name : nil, city: city?.value, applePlaceId: applePlaceId)
    }
}

extension Place {
    /// The city to list it under, which the server may know by a more usual name than the one it was given.
    var listedCity: String? { usualCity ?? city?.value }

    /// Whether it's in this city, by the name it was given or its usual one.
    func isIn(_ asked: String) -> Bool { [city?.value, usualCity].contains { $0?.isSameWord(as: asked) == true } }

    /// What to look for on the map first: Fond's idea of it.
    public var searchWords: String { [name, (city ?? country)?.value].compactMap(\.self).joined(separator: ", ") }

    /// What to suggest for the card once a place in `town` was picked on the map. Only ever their own words or what Fond
    /// already had: Apple's terms don't allow keeping what its map says, so `town` is just compared with.
    public func suggestion(for typed: String, in town: String?) -> (name: String, city: String) {
        let typed = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if let (name, city) = typed.splitting(off: town) { return (name, city) }
        let name = typed.splitting(off: (city ?? country)?.value)?.name ?? typed
        // Fond's guess was about somewhere else. Suggesting it would turn a wrong city into something they said.
        if let city, let town, city.source == .estimated, !town.isSameWord(as: city.value) { return (name, "") }
        return (name, city?.value ?? "")
    }
}

extension String {
    /// "Casa Lume, Porto" without its city, and the city as it's written here. nil when it doesn't end with that.
    fileprivate func splitting(off city: String?) -> (name: String, city: String)? {
        guard let city, !city.isEmpty, let end = range(of: city, options: [.caseInsensitive, .diacriticInsensitive, .backwards, .anchored]) else { return nil }
        let before = self[..<end.lowerBound]
        guard let last = before.last, last.isWhitespace || last == "," else { return nil }
        let name = before.trimmingCharacters(in: .whitespaces.union(CharacterSet(charactersIn: ",")))
        return name.isEmpty ? nil : (name, String(self[end]))
    }

    func isSameWord(as other: String) -> Bool {
        trimmingCharacters(in: .whitespaces).compare(other.trimmingCharacters(in: .whitespaces), options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame
    }

    /// Trimmed, no longer than the server takes, and nil when nothing is left.
    func kept(upTo longest: Int) -> String? {
        let short = String(decoding: trimmingCharacters(in: .whitespacesAndNewlines).utf16.prefix(longest), as: UTF16.self)
        return short.isEmpty ? nil : short
    }
}

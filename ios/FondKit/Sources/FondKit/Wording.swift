/// How a save reads. The same rule as in Fond's messages: whatever the creator didn't say is marked "probably".
extension Save {
    /// The name with "Probably" in front of it when the place is a guess.
    public var headline: String { isGuess ? "Probably \(name)" : name }

    /// True when the headline names a place that the creator didn't.
    public var isGuess: Bool { places.count == 1 && places[0].source == .estimated }

    /// The place, when there is one. Otherwise the title. Never show it without `isGuess`: a card sets "Probably" in its own type.
    public var name: String {
        if places.count == 1 { return places[0].name }
        if let title { return title.value }
        if !places.isEmpty { return "\(places.count) places" }
        return switch state {
        case .reading: "Looking at this one"
        case .read: "Saved post"
        case .unreadable: "Couldn't read this post"
        }
    }

    public var detail: String? {
        if places.count == 1 { return places[0].whereItIs }
        return places.isEmpty || title == nil ? nil : "\(places.count) places"
    }
}

extension Place {
    /// "Soho, probably London". When the place itself is a guess, the headline says so already.
    var whereItIs: String? {
        let area = area?.source == .estimated ? nil : area?.value // a guessed area adds nothing
        let town = city ?? country
        let guessed = source != .estimated && town?.source == .estimated
        let parts = [area, town?.value == area ? nil : town.map { (guessed ? "probably " : "") + $0.value }].compactMap(\.self)
        guard let first = parts.first else { return nil }
        return ([first.prefix(1).uppercased() + first.dropFirst()] + parts.dropFirst()).joined(separator: ", ")
    }
}

extension Category {
    public var name: String {
        switch self {
        case .foodPlace: "Food places"
        case .recipe: "Recipes"
        case .outfit: "Outfits"
        case .travelSpot: "Travel spots"
        case .homeTech: "Home & tech"
        case .other: "Other"
        }
    }
}

extension FondError {
    /// What to tell the person.
    public var message: String {
        switch self {
        case .refused(.linkExpired): "This link is too old or was replaced by a newer one. Send \"connect\" to Fond on Instagram for another."
        case .refused(.alreadyLinked): "Your Fond account is already connected to another Instagram account."
        case .refused(.instagramTaken): "This Instagram account is already connected to another Fond account. Sign in with the Apple Account you used before."
        case .refused(.signInRefused): "Apple didn't confirm the sign-in. Try again."
        case .refused(.signedOut): "You've been signed out. Sign in again."
        case .notReached: "Fond can't be reached. Check your connection and try again."
        case .refused(.badRequest), .broken: "Something went wrong at Fond. Try again in a bit."
        }
    }
}

import Foundation

/// How a save reads. The same rule as in Fond's messages: whatever the creator didn't say is marked "probably".
extension Save {
    /// The name with "Probably" in front of it when the place is a guess.
    public var headline: String { isGuess ? "Probably \(name)" : name }

    /// True when the headline names a place that the creator didn't.
    public var isGuess: Bool { places.count == 1 && places[0].isGuess }

    /// The place, when there is one. Otherwise the title. Never show it without `isGuess`: a card sets "Probably" in its own type.
    public var name: String {
        if places.count == 1 { return places[0].name }
        if let title { return title.value }
        if !places.isEmpty { return "\(places.count) places" }
        return switch state {
        case .reading: website.map { "Looking at \($0.site)" } ?? "Looking at this one"
        case .read: "Saved post"
        case .unreadable: website?.site ?? "Couldn't read this post"
        case .linkOnly: author.map { "Post by @\($0)" } ?? "Saved post"
        }
    }

    public var detail: String? {
        if places.count == 1 { return places[0].whereItIs }
        if places.isEmpty {
            if state == .unreadable, website != nil { return "Couldn't read this page" }
            return (category == .recipe ? recipe?.shortDetail : nil) ?? (title == nil ? nil : website?.site)
        }
        return title == nil ? nil : "\(places.count) places"
    }
}

extension Save {
    /// True while the day's limit keeps Fond from reading it. The app may have been open since yesterday, so the time counts.
    public func isPaused(now: Date = .now) -> Bool { state == .reading && pausedUntil.map { $0 > now } == true }
}

extension [Save] {
    /// Why these aren't read yet, and when they will be. nil when nothing keeps Fond from reading them.
    public func pause(now: Date = .now) -> String? {
        let waiting = filter { $0.isPaused(now: now) }
        guard let until = waiting.compactMap(\.pausedUntil).max() else { return nil }
        let when = DateFormatter()
        (when.dateStyle, when.timeStyle, when.doesRelativeDateFormatting, when.formattingContext) = (.medium, .short, true, .middleOfSentence)
        return "Fond has reached its limit for the day. \(waiting.count == 1 ? "1 save is" : "\(waiting.count) saves are") waiting, and it goes on \(when.string(from: until))."
    }
}

extension Save {
    /// What Fond knows about where the only place is, and how it knows.
    /// `canFix`: only the city is a guess. When the place is one too, "Find another" covers both.
    public var facts: [(text: String, source: String, canFix: Bool)] {
        guard places.count == 1, let place = places.first else { return [] }
        return [place.address, place.area, place.city, place.city == nil ? place.country : nil].compactMap(\.self).map { detail in
            if place.confirmed == true, detail.source == .estimated { return (detail.value, "You said so", false) }
            return (detail.source == .estimated ? "Probably \(detail.value)" : detail.value, detail.source.label, detail == place.city && place.canFixCity)
        }
    }

    /// Why there's nothing more to show, when that needs saying.
    public var whatIsMissing: String? {
        switch state {
        case .linkOnly: "Fond has the link to this post and nothing else, because it doesn't open links to Instagram. To have it read, open it and save it again, to the collection you share with Fond."
        case .unreadable where website != nil: "The site didn't let Fond read this page, or the page isn't there. The link is still yours. Add it again to have Fond try once more."
        case .unreadable: "Fond couldn't make out what this one is about. To have it tried again, save it once more to the collection you share with Fond."
        case .reading, .read: nil
        }
    }

    /// "post" or "page".
    public var kind: String { website == nil ? "post" : "page" }

    /// The post or the page itself.
    public var link: URL? { url.flatMap(URL.init).flatMap { $0.scheme == "https" || (website != nil && $0.scheme == "http") ? $0 : nil } }

    /// The page's own picture. The phone gets it from the site: Fond doesn't keep a copy.
    public var picture: URL? {
        #if DEBUG
        if let image = website?.image, image.hasPrefix("data:") { return URL(string: image) } // sample data
        #endif
        return website?.image.flatMap(URL.init).flatMap { $0.scheme == "https" ? $0 : nil }
    }

    /// Where it came from. A shared collection only passes on the video.
    public func origin(now: Date = .now) -> String {
        if state == .linkOnly { return "Saved on Instagram on \(savedAt.formatted(date: .long, time: .omitted)), says the file you brought in." }
        let when = RelativeDateTimeFormatter()
        when.dateTimeStyle = .named
        let saved = when.localizedString(for: min(savedAt, now), relativeTo: now)
        if let website { return "Saved \(saved) from \(website.site)." }
        return url == nil
            ? "Saved from your shared collection \(saved). Instagram doesn't pass on the link or who posted it, so there's nothing to play here."
            : "Saved \(saved)."
    }
}

extension Components.Schemas.Source {
    var label: String {
        switch self {
        case .creator: "The creator said so"
        case .website: "From the website"
        case .estimated: "Fond's guess"
        case .user: "You said so"
        }
    }
}

extension Place {
    /// True when neither the creator nor the person said it's this one.
    public var isGuess: Bool { source == .estimated && confirmed != true }

    /// The name, with "Probably" in front of it when it's a guess.
    public var headline: String { isGuess ? "Probably \(name)" : name }

    /// Only the city is a guess. When the place is one too, "Find another" covers both.
    public var canFixCity: Bool { !isGuess && confirmed != true && city?.source == .estimated }

    /// Apple Maps: the place itself when someone picked it on the map, otherwise a search for it. Google Maps is always
    /// a search by name, address and city, because we have no Google place IDs. mapsLink.ts on the server builds the same ones,
    /// but a place that was just put right has to open correctly before the server has answered.
    public func mapsLink(in app: MapsApp) -> URL {
        func escaped(_ words: String) -> String { words.addingPercentEncoding(withAllowedCharacters: .plainInLinks)! }
        if app == .apple, let applePlaceId { return URL(string: "https://maps.apple.com/place?place-id=\(escaped(applePlaceId))")! }
        let words = escaped(([name] + [address ?? (area?.source == .estimated ? nil : area), city ?? country].compactMap { $0?.value }).joined(separator: ", "))
        return URL(string: app == .apple ? "https://maps.apple.com/?q=\(words)" : "https://www.google.com/maps/search/?api=1&query=\(words)")!
    }

    /// "Soho, probably London", or "1 Fake Street, London" from a web page. When the place itself is a guess, the headline says so already.
    public var whereItIs: String? {
        let area = address?.value ?? (area?.source == .estimated ? nil : area?.value) // a guessed area adds nothing
        let town = city ?? country
        let guessed = source != .estimated && town?.source == .estimated
        let parts = [area, town?.value == area ? nil : town.map { (guessed ? "probably " : "") + $0.value }].compactMap(\.self)
        guard let first = parts.first else { return nil }
        return ([first.prefix(1).uppercased() + first.dropFirst()] + parts.dropFirst()).joined(separator: ", ")
    }
}

private extension CharacterSet {
    /// What encodeURIComponent leaves as it is.
    static let plainInLinks = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
}

extension CityCount {
    /// "3, 2 of them probably", when Fond worked out the city of two.
    public var howMany: String { probably == 0 ? "\(count)" : probably == count ? "\(count), probably" : "\(count), \(probably) of them probably" }
}

extension Session {
    /// What to run in Terminal so that Claude Code can read their saves, in any project: with a token, or by signing in
    /// on a web page. It takes away an earlier connection first, because Claude Code refuses a second one with the same name.
    public func claudeCodeCommand(for new: NewAgentToken? = nil) -> String {
        let add = "claude mcp remove --scope user fond >/dev/null 2>&1; claude mcp add --transport http --scope user fond \(agentAddress)"
        return if let new { "\(add) --header \"Authorization: Bearer \(new.token)\"" } else { "\(add) && claude mcp login fond" }
    }

    /// Where an agent finds their saves.
    public var agentAddress: String { server.appending(path: "mcp").absoluteString }
}

extension AgentToken {
    public func lastUsed(now: Date = .now) -> String { sayLastUsed(lastUsedAt, now) }
}

extension AgentConnection {
    /// The site is certain, the name is only what the agent calls itself.
    public func fromWhere(now: Date = .now) -> String { "From \(site). \(sayLastUsed(lastUsedAt, now))" }
}

private func sayLastUsed(_ lastUsedAt: Date?, _ now: Date) -> String {
    guard let lastUsedAt else { return "Not used yet" }
    let when = RelativeDateTimeFormatter()
    when.dateTimeStyle = .named
    return "Last used \(when.localizedString(for: min(lastUsedAt, now), relativeTo: now))"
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
        case .refused(.notFound): "This save isn't there any more."
        case .notReached: "Fond can't be reached. Check your connection and try again."
        case .refused(.notALink): "That isn't a link to a web page. Copy the page's address and try again."
        case .refused(.fromInstagram): "Posts from Instagram come in another way. Save this one to the collection you share with Fond and it shows up here, sorted."
        case .refused(.fromTiktok): "Fond can't save from TikTok yet. Web pages work here, and Instagram posts come in through the collection you share with Fond."
        case .refused(.tooManyRequests): "That was a lot at once. Wait a minute and try again."
        case .refused(.tooBig): "This file is larger than 20 MB. Pick saved_posts.json, which is a lot smaller."
        case .refused(.unknownFile): "Fond doesn't recognise this file. Pick saved_posts.json, from an export in the JSON format."
        case .refused(.collectionsFile): "This file lists your collections. Pick saved_posts.json, from the same folder."
        case .refused(.tooManyPosts): "This file holds more than 50,000 posts, and Fond can't take that many at once."
        case .refused(.tooManyOldSaves): "You've already brought in 100,000 old saves, and Fond can't take more than that."
        case .refused(.stillImporting): "Fond is still adding the posts from your last file. Try again when those are in."
        case .refused(.badRequest), .broken: "Something went wrong at Fond. Try again in a bit."
        #if DEBUG
        case .notRunning: "Fond isn't running on this Mac. Start it with “pnpm prototype” in the server folder."
        #endif
        }
    }
}

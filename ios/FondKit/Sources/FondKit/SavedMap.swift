import Foundation
import Observation

/// Every saved place, and where it is on Apple's map as far as we know.
/// Looking places up is slow on purpose, because Apple only allows so many a minute.
@MainActor @Observable
public final class SavedMap {
    /// One place in one save.
    public struct Entry: Identifiable {
        public let save: Save
        public let place: Place
        public var id: String { "\(save.id) \(place.foundAs)" }
        /// False while only the name and city say it's there. The name can be sure all the same: that's `place.isGuess`.
        public var isPicked: Bool { place.applePlaceId != nil }
        var wanted: Wanted { Wanted(place, in: save.category) }
    }

    /// A spot on the map, with every save that is about it.
    public struct Pin: Identifiable {
        public let spot: Spot
        public let entries: [Entry]
        public var id: Spot.ID { spot.id }
        public var isPicked: Bool { entries.contains(where: \.isPicked) }
        /// What to call it: the words of someone who was sure, when there are any.
        public var entry: Entry { entries.first(where: \.isPicked) ?? entries.first { !$0.place.isGuess } ?? entries[0] }
    }

    public struct Filter: Hashable, Sendable {
        public var category: Category?
        public var city: String?
        public init(category: Category? = nil, city: String? = nil) { (self.category, self.city) = (category, city) }
    }

    /// maybe: what to ask "Is it this one?" about. Often nothing.
    private enum Answer { case at(Spot), nowhere(maybe: [Spot]) }

    /// False until every save is in, so nothing is called missing too early.
    public private(set) var hasLoaded = false
    /// True while it waits for Apple to allow more.
    public private(set) var isWaiting = false

    /// Leaves some of Apple's 50 a minute for "Find another".
    static let perMinute = 30

    private var ids: [Save.ID] = []
    private var answers: [Wanted: Answer] = [:]
    /// Every spot seen so far, so that saying "Yes, it is" needs no other look.
    private var spots: [Spot.ID: Spot] = [:]
    /// Picked places that weren't found, and when. Apple says "no such place" also when it means "too many", so they're asked for again a minute later.
    private var doubted: [Wanted: Date] = [:]
    private var middles: [String: Spot?] = [:]
    private var asked: [Date] = []

    private let list: SavesList
    private let apple: any AppleMap
    private let now: () -> Date
    private let pause: (TimeInterval) async throws -> Void

    public convenience init(in list: SavesList) { self.init(in: list, apple: RealAppleMap()) }

    init(in list: SavesList, apple: any AppleMap, now: @escaping () -> Date = { .now }, pause: @escaping (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }) {
        (self.list, self.apple, self.now, self.pause) = (list, apple, now, pause)
    }

    /// All saves, page by page. The board only has those that were scrolled to.
    public func load() async throws {
        var all: [Save.ID] = []
        var next: String?
        repeat {
            let page = try await list.load { [next] in try await $0.saves(after: next) }
            try Task.checkCancellation()
            all += page.saves.map(\.id)
            if !hasLoaded { ids = all }
            next = page.next
        } while next != nil
        (ids, hasLoaded) = (all, true)
    }

    // MARK: What to show

    public var entries: [Entry] {
        ids.compactMap(list.latest).filter { $0.state != .reading }.flatMap { save in save.places.map { Entry(save: save, place: $0) } }
    }

    public func entries(_ filter: Filter) -> [Entry] {
        entries.filter { (filter.category == nil || $0.save.category == filter.category) && (filter.city == nil || $0.place.isIn(filter.city!)) }
    }

    /// Newest first.
    public func pins(_ filter: Filter) -> [Pin] {
        var order: [Spot] = [], there: [Spot.ID: [Entry]] = [:]
        for entry in entries(filter) {
            guard case .at(let spot) = answer(entry.wanted) else { continue }
            if there[spot.id] == nil { order.append(spot) }
            there[spot.id, default: []].append(entry)
        }
        return order.map { Pin(spot: $0, entries: there[$0.id]!) }
    }

    /// Looked for, and not found or not surely the same.
    public func missing(_ filter: Filter) -> [Entry] {
        entries(filter).filter { if case .nowhere = answer($0.wanted) { true } else { false } }
    }

    /// What to ask "Is it this one?" about for a missing place, best first. Only a question: it's no pin, and the server
    /// hears nothing of it until they say yes.
    public func suggestions(for entry: Entry) -> [Spot] { if case .nowhere(let maybe) = answer(entry.wanted) { maybe } else { [] } }

    /// Not looked for yet.
    public func waiting(_ filter: Filter) -> Int { entries(filter).count { answer($0.wanted) == nil } }

    public var categories: [Category] {
        let there = Set(entries.map(\.save.category))
        return Category.allCases.filter(there.contains)
    }

    /// Those with the most places first.
    public var cities: [String] {
        var found: [(usual: String, name: String, count: Int)] = []
        for place in entries.map(\.place) {
            guard let said = place.city?.value, let usual = place.listedCity else { continue }
            if let i = found.firstIndex(where: { $0.usual.isSameWord(as: usual) }) {
                found[i].count += 1
                if !found[i].name.isSameWord(as: said) { found[i].name = found[i].usual }
            } else { found.append((usual, said, 1)) }
        }
        return found.sorted { ($1.count, $0.name) < ($0.count, $1.name) }.map(\.name)
    }

    // MARK: "Show on map"

    /// Whether to offer it. It never looks a place up, because names only go to Apple when its map is open: the tab, or the small one on a save's page.
    public func isOnMap(_ save: Save, _ place: Place) -> Bool {
        switch answer(Entry(save: save, place: place).wanted) {
        case .at: true
        case .nowhere: false
        case nil: place.applePlaceId != nil
        }
    }

    /// Where a place is, for the small map on its save's page. nil when that isn't known yet, or not surely.
    public func spot(_ save: Save, _ place: Place) -> Spot? {
        if case .at(let spot) = answer(Entry(save: save, place: place).wanted) { spot } else { nil }
    }

    /// True once it was looked for, and wasn't surely there.
    public func isMissing(_ save: Save, _ place: Place) -> Bool {
        if case .nowhere = answer(Entry(save: save, place: place).wanted) { true } else { false }
    }

    /// The place someone wants to see. The map goes there and then calls `stopShowing`.
    public private(set) var toShow: Entry.ID?
    public func show(_ save: Save, _ place: Place) { toShow = Entry(save: save, place: place).id }
    public func stopShowing() { toShow = nil }

    public enum Shown: Equatable { case looking, at(Pin.ID), gone }
    /// How far along that is.
    public var shown: Shown? {
        guard let toShow else { return nil }
        guard let entry = entries.first(where: { $0.id == toShow }) else { return hasLoaded ? .gone : .looking }
        return switch answer(entry.wanted) {
        case .at(let spot): .at(spot.id)
        case .nowhere: .gone
        case nil: .looking
        }
    }

    // MARK: Looking places up

    private func answer(_ wanted: Wanted) -> Answer? { wanted.placeID.flatMap { spots[$0] }.map(Answer.at) ?? answers[wanted] }

    /// Looks up what the filter shows and hasn't been looked up yet, first what someone picked.
    /// Throws when Apple Maps can't be reached. Calling it again goes on where it stopped.
    public func lookUp(_ filter: Filter) async throws { try await lookUp { entries(filter) } }

    /// The places of one save, also before the others are in.
    public func lookUp(_ save: Save) async throws { try await lookUp { save.places.map { Entry(save: save, place: $0) } } }

    private func lookUp(_ shown: () -> [Entry]) async throws {
        defer { isWaiting = false }
        while let next = nextUp(shown()) {
            if let since = doubted[next] { try await wait(aMinuteAfter: since) }
            do {
                if let answer = try await ask(next) { answers[next] = answer }
            } catch AppleMapError.tooMany {
                asked = Array(repeating: now(), count: Self.perMinute)
            }
        }
    }

    private func nextUp(_ shown: [Entry]) -> Wanted? {
        let open = (shown.filter { $0.id == toShow } + shown).map(\.wanted)
        let fresh = open.filter { answer($0) == nil && doubted[$0] == nil }
        if toShow != nil, let first = fresh.first { return first }
        return fresh.first { $0.placeID != nil } ?? fresh.first ?? open.first { answer($0) == nil }
    }

    private func ask(_ wanted: Wanted) async throws -> Answer? {
        guard let id = wanted.placeID else {
            var seen: [Spot] = []
            let found = try await wanted.find {
                try await waitForRoom()
                let some = try await apple.search($0)
                seen += some
                return some
            } middle: { try await middle(of: $0) }
            if let found {
                spots[found.id] = found
                return .at(found)
            }
            // From what Apple just said, so it costs no other search.
            let maybe = try await wanted.suggestions(in: seen) { try await middle(of: $0) }
            for spot in maybe { spots[spot.id] = spot }
            return .nowhere(maybe: maybe)
        }
        try await waitForRoom()
        if let spot = try await apple.spot(id) {
            spots[id] = spot
            return .at(spot)
        }
        if doubted.removeValue(forKey: wanted) != nil { return .nowhere(maybe: []) }
        doubted[wanted] = now()
        return nil
    }

    /// Of a city or a neighbourhood.
    private func middle(of name: String) async throws -> Spot? {
        if let known = middles[name] { return known }
        let found = try await apple.city(name)
        middles[name] = .some(found)
        return found
    }

    private func waitForRoom() async throws {
        try Task.checkCancellation()
        if asked.count >= Self.perMinute { try await wait(aMinuteAfter: asked[asked.count - Self.perMinute]) }
        asked.append(now())
        asked.removeFirst(max(0, asked.count - Self.perMinute))
    }

    private func wait(aMinuteAfter moment: Date) async throws {
        let left = 60 - now().timeIntervalSince(moment)
        guard left > 0 else { return }
        isWaiting = true
        defer { isWaiting = false }
        try await pause(left)
    }
}

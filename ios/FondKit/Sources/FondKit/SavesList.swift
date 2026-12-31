import Foundation
import Observation

/// The saves on screen, page by page, and what someone does to them.
/// A change shows at once. When the server refuses it, it goes away again and the call throws.
@MainActor @Observable
public final class SavesList {
    /// What can still be taken back, for as long as the screen offers it.
    public struct Undo: Identifiable, Sendable {
        public let id = UUID()
        public let message: String
        fileprivate let save: Save.ID
        /// nil for a deletion, which is only sent once it can't be taken back any more.
        fileprivate let opposite: SaveChange?
    }

    private struct Pending { let id = UUID(), save: Save.ID, change: SaveChange }

    /// False until the first page is in, so an empty list isn't shown too early.
    public private(set) var hasLoaded = false
    public private(set) var undo: Undo?

    /// How many changes the server has accepted. Anything counted before the last one is out of date.
    public private(set) var accepted = 0

    /// How many old saves there are of which only the link is known. They have a page of their own: see `OlderSaves`.
    public private(set) var linkCount = 0

    /// Every save seen so far, on the board or in a search, as the server last told us, plus every change it has accepted since.
    private var known: [Save.ID: Save] = [:]
    /// What the board has loaded, in the server's order.
    private var board: [Save.ID] = []
    /// Not accepted yet, oldest first.
    private var pending: [Pending] = []

    private let session: Session
    private var next: String?
    private var isLoadingMore = false
    private var sending: Task<Void, any Error>?

    public init(session: Session) { self.session = session }

    public var saves: [Save] { board.compactMap(latest).filter { !$0.isOnlyALink } }

    /// The save as it is now, wherever it was found. nil when it's gone.
    public func latest(_ id: Save.ID) -> Save? {
        pending.reduce(known[id]) { save, waiting in waiting.save == id ? save.flatMap(waiting.change.applied) : save }
    }

    // MARK: Loading

    public func refresh() async throws {
        let page = try await load { try await $0.saves() }
        (board, next, linkCount) = (page.saves.map(\.id), page.next, page.linkCount ?? 0)
        hasLoaded = true
    }

    /// Call when a card comes on screen. Does nothing until that's the last one.
    public func loadMore(at save: Save) async throws {
        guard let after = next, save.id == saves.last?.id, !isLoadingMore else { return }
        isLoadingMore = true
        defer { isLoadingMore = false }
        let page = try await load { try await $0.saves(after: after) }
        guard after == next else { return } // refreshed meanwhile
        board += page.saves.map(\.id)
        next = page.next
    }

    /// Asks again and again until it's cancelled, so that new saves show up by themselves: often while Fond is reading one.
    public func keepUp(soon: Duration = .seconds(3), later: Duration = .seconds(20)) async {
        var waitingFor: [Save.ID] = [], times = 0
        while !Task.isCancelled {
            if hasLoaded { try? await catchUp() } // no news isn't worth a message, and the next time may work
            let now = reading.filter { !$0.isPaused() }.map(\.id)
            (waitingFor, times) = (now, now == waitingFor ? times + 1 : 0)
            // After five minutes of nothing, those aren't going to be read any second now.
            let isSoon = !hasLoaded || (!now.isEmpty && times < 100)
            guard (try? await Task.sleep(for: isSoon ? soon : later)) != nil else { return }
        }
    }

    /// Like `refresh`, but the pages that were loaded after the first one stay, so nobody loses their place.
    func catchUp() async throws {
        let page = try await load { try await $0.saves() }
        let ids = page.saves.map(\.id)
        if let last = ids.last, page.next != nil, let place = board.firstIndex(of: last) {
            let first = Set(ids)
            board = ids + board[(place + 1)...].filter { !first.contains($0) }
        } else {
            (board, next) = (ids, page.next)
        }
        linkCount = page.linkCount ?? 0
    }

    /// Asks for a page of saves and remembers them. Asks again when a change was accepted meanwhile, because an answer
    /// from before it would undo it on screen.
    func load(_ page: (Session) async throws -> SavesPage) async throws -> SavesPage {
        while true {
            let before = accepted
            let page = try await page(session)
            guard before == accepted else { continue }
            for save in page.saves where known[save.id] != save { known[save.id] = save } // the screen is only drawn again for news
            return page
        }
    }

    public func overview() async throws -> Overview { try await session.overview() }

    // MARK: Adding

    /// Saves the web page that these words link to. `isNew` is false when they had it already.
    public func add(linkIn words: String) async throws -> (save: Save, isNew: Bool) {
        let added = try await session.saveLink(in: words)
        accepted += 1 // a list that is on its way doesn't have it
        known[added.save.id] = added.save
        if !board.contains(added.save.id) { putOnBoard(added.save) }
        return added
    }

    /// Asks how far Fond is with a save, until it has been read or a minute has passed.
    public func follow(_ save: Save, askingEvery pause: Duration = .seconds(2)) async {
        // One that couldn't be read before is tried again, so then it's done once that changes.
        for _ in 0..<30 where save.state != .read && latest(save.id)?.state == save.state {
            guard (try? await Task.sleep(for: pause)) != nil else { return }
            do {
                _ = try await load { SavesPage(saves: [try await $0.save(save.id)]) }
            } catch FondError.refused(.notFound) {
                try? await refresh() // it turned out to be a page they had
                return
            } catch {} // the next time may work
        }
    }

    /// Where it belongs by its date. Below what has been loaded it comes with a later page.
    private func putOnBoard(_ save: Save) {
        if let place = board.firstIndex(where: { known[$0].map { $0.savedAt < save.savedAt } ?? false }) { board.insert(save.id, at: place) } else if next == nil { board.append(save.id) }
    }

    // MARK: Changing

    public func setDone(_ save: Save, _ done: Bool) async throws { try await send(.done(done), for: save.id) }

    public func setNote(_ save: Save, _ note: String) async throws {
        let note = note.trimmingCharacters(in: .whitespacesAndNewlines)
        if note != save.note ?? "" { try await send(.note(note), for: save.id) }
    }

    public func move(_ save: Save, to category: Category) async throws {
        guard category != save.category else { return }
        try await send(.move(category), for: save.id, undo: Undo(message: "Moved to \(category.name)", save: save.id, opposite: .move(save.category)))
    }

    /// "Yes, it is": the place is the right one. With `applePlaceID` when they said so about a spot on the map.
    public func confirmPlace(_ save: Save, _ place: Place, applePlaceID: String? = nil) async throws {
        let message = "It's \(place.name)"
        // The server keeps one of these for each save. Which of several places is right is a correction that changes nothing else.
        if save.places.count > 1 || applePlaceID != nil {
            try await correct(save, place, PlaceChange(foundName: place.foundAs, name: place.name, city: place.city?.value, applePlaceId: applePlaceID ?? place.applePlaceId), saying: message)
        } else if place.isGuess {
            try await send(.confirm(place.name), for: save.id, undo: Undo(message: message, save: save.id, opposite: .confirm("")))
        }
    }

    /// The place is another one. `applePlaceID` is left out when it isn't on Apple's map.
    public func correctPlace(_ save: Save, _ place: Place, name: String, city: String, applePlaceID: String?) async throws {
        guard let name = name.kept(upTo: 500) else { return }
        try await correct(save, place, PlaceChange(foundName: place.foundAs, name: name, city: city.kept(upTo: 200), applePlaceId: applePlaceID), saying: "It's \(name)")
    }

    /// The place is right, but it's in another city.
    public func correctCity(_ save: Save, _ place: Place, _ city: String) async throws {
        guard let city = city.kept(upTo: 200) else { return }
        var change = place.asChange
        change.city = city
        try await correct(save, place, change, saying: "It's in \(city)")
    }

    private func correct(_ save: Save, _ before: Place, _ change: PlaceChange, saying message: String) async throws {
        guard before.corrected(change) != before else { return }
        try await send(.place(change), for: save.id, undo: Undo(message: message, save: save.id, opposite: .putBack(before)))
    }

    /// Takes it off the screen. The server hears about it from `finishUndo`.
    public func delete(_ save: Save) async throws {
        let earlier = finish(undo)
        pending.append(Pending(save: save.id, change: .delete))
        sendBeforeLeaving()
        undo = Undo(message: save.places.isEmpty && save.title == nil ? "Deleted the post" : "Deleted “\(save.headline)”", save: save.id, opposite: nil)
        try await earlier?.value
    }

    public func takeBack() async throws {
        guard let undo else { return }
        self.undo = nil
        if let opposite = undo.opposite {
            try await send(opposite, for: undo.save)
        } else {
            pending.removeAll { $0.save == undo.save && $0.change == .delete }
        }
    }

    /// Call when the offer to undo has been up long enough, or the app is about to go away.
    public func finishUndo() async throws {
        let last = finish(undo)
        undo = nil
        try await last?.value
    }

    /// Sends the deletion that was held back, if it was one.
    private func finish(_ undo: Undo?) -> Task<Void, any Error>? {
        guard let undo, undo.opposite == nil else { return nil }
        return pending.first { $0.save == undo.save && $0.change == .delete }.map(start)
    }

    private func send(_ change: SaveChange, for save: Save.ID, undo new: Undo? = nil) async throws {
        let earlier = new == nil ? nil : finish(undo)
        if let new { undo = new }
        let mine = Pending(save: save, change: change)
        pending.append(mine)
        let task = start(mine)
        do {
            try await task.value
        } catch {
            if let new, undo?.id == new.id { undo = nil }
            throw error
        }
        try await earlier?.value
    }

    /// One at a time and in order, so that tapping something twice ends on the second tap. In a task of its own,
    /// so that leaving the screen doesn't stop it halfway.
    private func start(_ waiting: Pending) -> Task<Void, any Error> {
        let task = Task { [previous = sending] in
            _ = await previous?.result
            defer { pending.removeAll { $0.id == waiting.id } }
            do {
                try await session.change(waiting.save, waiting.change)
            } catch FondError.refused(.notFound) {
                known[waiting.save] = nil
                accepted += 1
                if waiting.change == .delete { return }
                throw FondError.refused(.notFound)
            }
            let before = known[waiting.save], after = before.flatMap(waiting.change.applied)
            known[waiting.save] = after
            accepted += 1
            // An old save that gets a category moves to the board, and the other way round.
            linkCount += (after?.isOnlyALink == true ? 1 : 0) - (before?.isOnlyALink == true ? 1 : 0)
            if let after, !after.isOnlyALink, !board.contains(after.id), before?.isOnlyALink == true { putOnBoard(after) }
        }
        sending = task
        sendBeforeLeaving()
        return task
    }

    /// Not from `init`, because SwiftUI also makes lists that it never shows.
    private func sendBeforeLeaving() {
        session.sendTheRest = { [weak self] in
            try await self?.finishUndo()
            _ = await self?.sending?.result
        }
    }
}

extension SavesList {
    /// Saves that are still being read. They have no category yet.
    public var reading: [Save] { saves.filter { $0.state == .reading } }

    /// Everything else by category, in the server's order and without the empty ones.
    public var sections: [(category: Category, saves: [Save])] {
        let read = Dictionary(grouping: saves.filter { $0.state != .reading }, by: \.category)
        return Category.allCases.compactMap { category in read[category].map { (category, $0) } }
    }
}

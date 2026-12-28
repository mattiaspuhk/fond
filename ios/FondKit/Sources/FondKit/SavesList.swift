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

    /// As the server last told us, plus every change it has accepted since.
    private var known: [Save] = []
    /// Not accepted yet, oldest first.
    private var pending: [Pending] = []

    private let session: Session
    private var next: String?
    private var isLoadingMore = false
    private var accepted = 0
    private var sending: Task<Void, any Error>?

    public init(session: Session) { self.session = session }

    public var saves: [Save] {
        if pending.isEmpty { return known }
        return known.compactMap { save in
            pending.reduce(Optional(save)) { save, waiting in waiting.save == save?.id ? save.flatMap(waiting.change.applied) : save }
        }
    }

    // MARK: Loading

    public func refresh() async throws {
        var before: Int
        repeat {
            before = accepted
            let page = try await session.saves()
            // An answer from before a change was accepted would undo it on screen.
            if before == accepted { (known, next, hasLoaded) = (page.saves, page.next, true) }
        } while before != accepted
    }

    /// Call when a card comes on screen. Does nothing until that's the last one.
    public func loadMore(at save: Save) async throws {
        guard let after = next, save.id == saves.last?.id, !isLoadingMore else { return }
        isLoadingMore = true
        defer { isLoadingMore = false }
        let page = try await session.saves(after: after)
        guard after == next else { return } // refreshed meanwhile
        known += page.saves
        next = page.next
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

    /// "Yes, it is": the only place of this save is the right one.
    public func confirmPlace(_ save: Save) async throws {
        guard save.isGuess else { return }
        try await send(.confirm(save.places[0].name), for: save.id, undo: Undo(message: "It's \(save.name)", save: save.id, opposite: .confirm("")))
    }

    /// Takes it off the screen. The server hears about it from `finishUndo`.
    public func delete(_ save: Save) async throws {
        let earlier = finish(undo)
        pending.append(Pending(save: save.id, change: .delete))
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
                known.removeAll { $0.id == waiting.save }
                accepted += 1
                if waiting.change == .delete { return }
                throw FondError.refused(.notFound)
            }
            known = known.compactMap { $0.id == waiting.save ? waiting.change.applied(to: $0) : $0 }
            accepted += 1
        }
        sending = task
        return task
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

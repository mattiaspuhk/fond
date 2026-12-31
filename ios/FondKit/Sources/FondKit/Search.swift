import Foundation
import Observation

/// What someone looks for. What's left out doesn't matter.
public struct Search: Hashable, Sendable {
    public var words: String
    public var category: Category?
    public var city: String?

    /// - Parameter words: every one of them has to be in the save.
    public init(words: String = "", category: Category? = nil, city: String? = nil) {
        // The server takes no more.
        self.words = String(decoding: words.trimmingCharacters(in: .whitespacesAndNewlines).utf16.prefix(200), as: UTF16.self)
        (self.category, self.city) = (category, city)
    }

    public var isEmpty: Bool { words.isEmpty && category == nil && city == nil }
}

/// The saves a search finds, page by page. They're the same saves as on the board, so a change shows in both.
@MainActor @Observable
public final class FoundSaves {
    /// What the saves below were found with. nil until the first answer.
    public private(set) var search: Search?
    private var ids: [Save.ID] = []
    private var next: String?
    private var isLoadingMore = false
    private let list: SavesList

    public init(in list: SavesList) { self.list = list }

    /// Without those that were deleted since, or moved out of the category that was asked for.
    public var saves: [Save] { ids.compactMap(list.latest).filter { search?.category == nil || $0.category == search?.category } }

    /// Keeps what was found before until the answer is in.
    public func look(for search: Search) async throws {
        let page = try await list.load { try await $0.search(search) }
        try Task.checkCancellation() // someone typed on
        (self.search, ids, next) = (search, page.saves.map(\.id), page.next)
    }

    /// Call when a card comes on screen. Does nothing until that's the last one.
    public func loadMore(at save: Save) async throws {
        guard let search, let after = next, save.id == saves.last?.id, !isLoadingMore else { return }
        isLoadingMore = true
        defer { isLoadingMore = false }
        let page = try await list.load { try await $0.search(search, after: after) }
        guard search == self.search, after == next else { return }
        ids += page.saves.map(\.id)
        next = page.next
    }
}

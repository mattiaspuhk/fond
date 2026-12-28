import Foundation
import Observation

/// The saves on screen, page by page.
@MainActor @Observable
public final class SavesList {
    public private(set) var saves: [Save] = []
    /// False until the first page is in, so an empty list isn't shown too early.
    public private(set) var hasLoaded = false

    private let session: Session
    private var next: String?
    private var isLoadingMore = false

    public init(session: Session) { self.session = session }

    public func refresh() async throws {
        let page = try await session.saves()
        (saves, next, hasLoaded) = (page.saves, page.next, true)
    }

    /// Call when a row comes on screen. Does nothing until that's the last one.
    public func loadMore(at save: Save) async throws {
        guard let after = next, save.id == saves.last?.id, !isLoadingMore else { return }
        isLoadingMore = true
        defer { isLoadingMore = false }
        let page = try await session.saves(after: after)
        guard after == next else { return } // refreshed meanwhile
        saves += page.saves
        next = page.next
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

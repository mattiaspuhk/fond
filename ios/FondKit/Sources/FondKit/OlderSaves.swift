import Foundation
import Observation

/// Old saves from Instagram's export of which only the link is known, page by page. They'd bury the board, so they aren't on it.
@MainActor @Observable
public final class OlderSaves {
    public private(set) var hasLoaded = false
    private var ids: [Save.ID] = []
    private var next: String?
    private var isLoadingMore = false
    private let list: SavesList

    public init(in list: SavesList) { self.list = list }

    /// Without those that were deleted since, or given a category.
    public var saves: [Save] { ids.compactMap(list.latest).filter(\.isOnlyALink) }

    /// By the month they were saved in, newest first.
    public var months: [(month: Date, saves: [Save])] {
        saves.reduce(into: []) { months, save in
            let month = Calendar.current.dateInterval(of: .month, for: save.savedAt)?.start ?? save.savedAt
            if months.last?.month == month { months[months.count - 1].saves.append(save) } else { months.append((month, [save])) }
        }
    }

    public func refresh() async throws {
        let page = try await list.load { try await $0.saves(onlyLinks: true) }
        (ids, next, hasLoaded) = (page.saves.map(\.id), page.next, true)
    }

    /// Call when a row comes on screen. Does nothing until that's the last one.
    public func loadMore(at save: Save) async throws {
        guard let after = next, save.id == saves.last?.id, !isLoadingMore else { return }
        isLoadingMore = true
        defer { isLoadingMore = false }
        let page = try await list.load { try await $0.saves(after: after, onlyLinks: true) }
        guard after == next else { return }
        ids += page.saves.map(\.id)
        next = page.next
    }
}

extension Save {
    /// Nothing is known about it but its link, and nobody has given it a category.
    public var isOnlyALink: Bool { state == .linkOnly && category == .other }
}

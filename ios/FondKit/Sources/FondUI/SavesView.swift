import FondKit
import SwiftUI

/// A plain list for now. The moodboard replaces it in piece 6.
struct SavesView: View {
    @State private var list: SavesList
    @State private var problem: String?

    init(session: Session) { _list = State(initialValue: SavesList(session: session)) }

    var body: some View {
        NavigationStack {
            List(list.saves, id: \.id) { save in
                SaveRow(save: save).task { problem = await problemWith { try await list.loadMore(at: save) } ?? problem }
            }
            .listStyle(.plain)
            .overlay {
                if !list.hasLoaded {
                    if problem == nil { ProgressView() }
                } else if list.saves.isEmpty {
                    ContentUnavailableView("Nothing saved yet", systemImage: "bookmark", description: Text("Save a reel to the collection you share with Fond, and it shows up here."))
                }
            }
            .refreshable { await refresh() }
            .navigationTitle("Saves")
            .toolbar { SettingsButton() }
        }
        .task { await refresh() }
        .alert(for: $problem)
    }

    private func refresh() async { problem = await problemWith { try await list.refresh() } }
}

struct SaveRow: View {
    let save: Save

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(save.category.emoji).accessibilityLabel(save.category.name)
            VStack(alignment: .leading, spacing: 2) {
                // Words from strangers' posts, so never read as formatting or links.
                Text(verbatim: save.headline).font(.headline).foregroundStyle(save.state == .read ? .primary : .secondary)
                if let detail = save.detail { Text(verbatim: detail).font(.subheadline).foregroundStyle(.secondary) }
                Text(save.savedAt, format: .relative(presentation: .named)).font(.caption).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

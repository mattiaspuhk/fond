import FondKit
import SwiftUI

/// Old saves from Instagram's export of which Fond only has the link. A plain list by month: as cards they'd all look the same.
struct OlderSavesPage: View {
    struct Link: Hashable {}
    let list: SavesList
    @Binding var problem: String?
    @State private var older: OlderSaves
    @State private var failed: String?

    init(list: SavesList, problem: Binding<String?>) {
        (self.list, _problem) = (list, problem)
        _older = State(initialValue: OlderSaves(in: list))
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 26) {
                Text("You brought these in from Instagram. Fond has the link, the date and often who posted it, and nothing else, because it doesn't open links to Instagram. To have one read, open it and save it again, to the collection you share with Fond.")
                ForEach(older.months, id: \.month) { month, saves in
                    VStack(alignment: .leading, spacing: 10) {
                        Heading(month.formatted(.dateTime.month(.wide).year()), size: 20, relativeTo: .title3)
                        RowGroup {
                            ForEach(saves) { save in
                                NavigationLink(value: OpenSave(save: save, from: nil)) { Row(save.headline, value: save.savedAt.formatted(.dateTime.day().month()), symbol: "chevron.right") }
                                    .accessibilityElement(children: .combine)
                                    .task(id: older.saves.last?.id) { problem = await problemWith { try await older.loadMore(at: save) } ?? problem }
                            }
                        }
                    }
                }
            }
            .padding(.top, 8)
            .boardMargins()
        }
        .overlay {
            if let failed {
                ContentUnavailableView { Label("Fond isn't answering", systemImage: "wifi.slash") } description: { Text(verbatim: failed) } actions: { Button("Try again") { Task { await refresh() } } }.background(.background)
            } else if !older.hasLoaded {
                ProgressView()
            }
        }
        .bigTitle("Older saves")
        .refreshable { await refresh() }
        .task { if !older.hasLoaded { await refresh() } }
    }

    private func refresh() async { failed = await problemWith { try await older.refresh() } }

    /// The way there, at the end of the board.
    struct Bar: View {
        let count: Int

        var body: some View {
            NavigationLink(value: Link()) {
                QuietBar(title: count == 1 ? "1 older save" : "\(count.formatted()) older saves") {
                    HStack(spacing: 6) {
                        Text("Only links")
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).accessibilityHidden(true)
                    }
                }
            }
            .buttonStyle(.plain)
        }
    }
}

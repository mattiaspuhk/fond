import FondKit
import SwiftUI

/// Finding a save again. Before anything is typed: every category and city there is.
struct SearchView: View {
    @Binding var typed: String
    let list: SavesList
    @Binding var problem: String?
    @State private var overview: Overview?
    @State private var overviewProblem: String?
    @Namespace private var cards

    var body: some View {
        NavigationStack {
            Group {
                let search = Search(words: typed)
                if search.isEmpty { start } else { FoundList(search: search, list: list, problem: $problem, cards: cards) }
            }
            .scrollDismissesKeyboard(.immediately)
            .bigTitle("Search")
            .opensSaves(of: list, growingIn: cards, problem: $problem)
        }
        // Here and not on the tabs: there, tapping the clock on the board leaves it stuck just below the top, and deaf to every tap.
        .searchable(text: $typed, prompt: "Name, city or category")
        // Again after every change, because moving or deleting changes the counts.
        .task(id: list.accepted) { await count() }
    }

    @ViewBuilder private var start: some View {
        if let overview {
            if overview.categories.isEmpty {
                ContentUnavailableView("Nothing to find yet", systemImage: "magnifyingglass", description: Text("Your saves show up here once Fond has read them."))
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 26) {
                        CategoryTiles(counts: overview.categories)
                        if !overview.cities.isEmpty { cities(overview.cities) }
                    }
                    .padding(.top, 8)
                    .boardMargins()
                }
                .refreshable { await count() }
            }
        } else if let overviewProblem {
            NotFound(title: "Fond can't search right now", words: overviewProblem) { await count() }
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func cities(_ cities: [CityCount]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Heading("Cities", size: 20, relativeTo: .title3)
            RowGroup {
                ForEach(cities, id: \.name) { city in
                    NavigationLink(value: Search(city: city.name)) { Row(city.name, value: city.howMany, symbol: "chevron.right") }
                        .accessibilityElement(children: .combine)
                }
            }
        }
    }

    private func count() async {
        do {
            overview = try await list.overview()
            overviewProblem = nil
        } catch {
            overviewProblem = await problemWith { throw error }
        }
    }
}

private struct CategoryTiles: View {
    let counts: [CategoryCount]
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        LazyVGrid(columns: Array(repeating: GridItem(spacing: CardGrid.gap), count: typeSize.columns), spacing: CardGrid.gap) {
            ForEach(counts, id: \.category) { item in
                let category = item.category
                NavigationLink(value: Search(category: category)) {
                    VStack(alignment: .leading, spacing: 8) {
                        Heading(category.name, size: 20, relativeTo: .title3).accessibilityRemoveTraits(.isHeader)
                        Spacer(minLength: 0)
                        Text(item.count, format: .number).font(.subheadline.weight(.semibold))
                    }
                    .padding(SaveCard.padding)
                    .frame(maxWidth: .infinity, minHeight: 92, alignment: .leading)
                    .foregroundStyle(category.style(.text))
                    .background(category.style(.card), in: SaveCard.shape)
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// Everything in one category or city.
struct FoundPage: View {
    let search: Search
    let list: SavesList
    @Binding var problem: String?
    let cards: Namespace.ID

    var body: some View {
        FoundList(search: search, list: list, problem: $problem, cards: cards)
            .bigTitle(search.category?.name ?? search.city ?? "")
    }
}

/// What a search finds, as the same cards as on the board.
private struct FoundList: View {
    let search: Search
    let list: SavesList
    @Binding var problem: String?
    let cards: Namespace.ID
    @State private var found: FoundSaves
    @State private var failed: String?
    @State private var width: CGFloat = 0

    init(search: Search, list: SavesList, problem: Binding<String?>, cards: Namespace.ID) {
        (self.search, self.list, self.cards, _problem) = (search, list, cards, problem)
        _found = State(initialValue: FoundSaves(in: list))
    }

    var body: some View {
        ScrollView {
            CardGrid(saves: found.saves, width: width, search: found.search, cards: cards, last: found.saves.last?.id) { save in
                problem = await problemWith { try await found.loadMore(at: save) } ?? problem
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .padding(.top, 8)
            .boardMargins()
            .animation(.smooth(duration: 0.35), value: found.saves.map(\.id))
        }
        .overlay {
            if let failed {
                NotFound(title: "Fond can't search right now", words: failed) { await look() }.background(.background)
            } else if found.search == nil {
                ProgressView()
            } else if found.saves.isEmpty {
                if search.words.isEmpty {
                    ContentUnavailableView("Nothing here any more", systemImage: "tray")
                } else {
                    ContentUnavailableView {
                        Label { Text(verbatim: "Nothing for “\(search.words)”") } icon: { Image(systemName: "magnifyingglass") }
                    } description: {
                        Text("Fond looks at names, places, categories and your notes.")
                    }
                }
            }
        }
        .task(id: search) {
            // Waits until someone stops typing for a moment.
            if !search.words.isEmpty { try? await Task.sleep(for: .seconds(0.25)) }
            if !Task.isCancelled, found.search != search { await look() }
        }
    }

    private func look() async {
        let problem = await problemWith { try await found.look(for: search) }
        if !Task.isCancelled { failed = problem }
    }
}

private struct NotFound: View {
    let title: LocalizedStringKey
    let words: String
    let again: () async -> Void

    var body: some View {
        ContentUnavailableView { Label(title, systemImage: "wifi.slash") } description: { Text(verbatim: words) } actions: { Button("Try again") { Task { await again() } } }
    }
}

import FondKit
import SwiftUI

/// Everything saved, by category.
struct BoardView: View {
    let list: SavesList
    @Binding var problem: String?
    @State private var width: CGFloat = 0
    @State private var path = NavigationPath()
    @State private var isAdding = false
    @Environment(Session.self) private var session
    @Namespace private var cards

    var body: some View {
        NavigationStack(path: $path) {
            board.withoutBar().opensSaves(of: list, growingIn: cards, problem: $problem)
                .navigationDestination(for: OlderSavesPage.Link.self) { _ in OlderSavesPage(list: list, problem: $problem) }
        }
        // On the stack and not the board, so that coming back from a save doesn't load everything again and lose the place.
        // Again once old saves have come in, or those of their Instagram.
        .task(id: [session.lastImport?.status == .saving, session.me?.instagram == nil]) { await refresh() }
        .sheet(isPresented: $isAdding) { AddLinkSheet(list: list) { path.append(OpenSave(save: $0, from: nil)) } }
    }

    private var board: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 26) {
                VStack(spacing: 8) {
                    HStack {
                        Heading("Fond", size: 34, relativeTo: .largeTitle)
                        Spacer()
                        Group {
                            Button("Add a link", systemImage: "plus") { isAdding = true }
                            SettingsButton()
                        }
                        .labelStyle(.iconOnly).buttonStyle(.glass).buttonBorderShape(.circle).controlSize(.large)
                    }
                    let looking = list.reading.filter { !$0.isPaused() }
                    if !looking.isEmpty { ReadingBar(saves: looking) }
                    if let pause = list.reading.pause() { PausedBar(why: pause) }
                }
                if list.hasLoaded, list.saves.isEmpty { FirstSave(width: width) { isAdding = true } }
                if width > 0 { ForEach(list.sections, id: \.category) { section($0.category, $0.saves) } }
                if list.linkCount > 0 { OlderSavesPage.Bar(count: list.linkCount) }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .boardMargins()
            .animation(.smooth(duration: 0.35), value: list.saves.map(\.id))
        }
        .readableClock()
        .overlay { if !list.hasLoaded, problem == nil { ProgressView() } }
        .refreshable { await refresh() }
    }

    private func section(_ category: FondKit.Category, _ saves: [Save]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            NavigationLink(value: Search(category: category)) {
                HStack(spacing: 6) {
                    Heading(category.name, size: 20, relativeTo: .title3)
                    Image(systemName: "chevron.right").font(.footnote.weight(.bold)).foregroundStyle(QuietText()).accessibilityHidden(true)
                }
                .frame(minHeight: 44)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Shows all of them")
            .accessibilityAddTraits(.isHeader)
            // Room to tap, without moving anything.
            .padding(.vertical, -10)
            CardGrid(saves: saves, width: width, cards: cards, last: list.saves.last?.id) { save in
                problem = await problemWith { try await list.loadMore(at: save) } ?? problem
            }
        }
    }

    private func refresh() async { problem = await problemWith { try await list.refresh() } }
}

/// A card that was tapped.
struct OpenSave: Hashable {
    struct Source: Hashable { let id: Save.ID, search: Search? }
    let save: Save
    /// The same save can be on the board and on a page above it.
    let from: Search?
    var source: Source { Source(id: save.id, search: from) }
}

/// Cards in columns, each of which opens its save.
struct CardGrid: View {
    let saves: [Save]
    let width: CGFloat
    /// What found them. nil on the board.
    var search: Search?
    let cards: Namespace.ID
    /// The last card of all, which may be in another section.
    let last: Save.ID?
    let appeared: (Save) async -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static let gap: CGFloat = 8

    var body: some View {
        let columns = typeSize.columns
        let cardWidth = (width - Self.gap * CGFloat(columns - 1)) / CGFloat(columns)
        Masonry(columns: columns, gap: Self.gap) {
            ForEach(saves, id: \.id) { save in
                NavigationLink(value: OpenSave(save: save, from: search)) { SaveCard(save: save, width: cardWidth) }
                    .buttonStyle(.plain)
                    .growthSource(OpenSave(save: save, from: search).source, in: cards)
                    .transition(reduceMotion ? .opacity : .scale(scale: 0.9).combined(with: .opacity))
                    // Again when another card has become the last one, for example because that was deleted.
                    .task(id: last) { await appeared(save) }
            }
        }
    }
}

extension DynamicTypeSize {
    /// Of cards next to each other.
    var columns: Int { isAccessibilitySize ? 1 : 2 }
}

extension View {
    /// Where cards and headings lead.
    func opensSaves(of list: SavesList, growingIn cards: Namespace.ID, problem: Binding<String?>) -> some View {
        navigationDestination(for: OpenSave.self) { SavePage(opened: $0.save, list: list, problem: problem).withoutTabs().growing(from: $0.source, in: cards) }
            .navigationDestination(for: Search.self) { FoundPage(search: $0, list: list, problem: problem, cards: cards) }
    }

    func boardMargins() -> some View { padding(.horizontal, 16).padding(.bottom, 26) }

    /// Keeps the clock readable when cards pass under it.
    func readableClock() -> some View {
        safeAreaBar(edge: .top, spacing: 0) { Color.clear.frame(height: 0) }.scrollEdgeEffectStyle(.hard, for: .top)
    }
}

extension View {
    /// A page's title in Fond's own type. Small and in the bar once the page is scrolled.
    @ViewBuilder func bigTitle(_ title: String) -> some View {
        // It can be a city's name from a post, so never read as formatting.
        let titled = navigationTitle(Text(verbatim: title))
        #if os(iOS)
        titled.toolbarTitleDisplayMode(.large).toolbar { ToolbarItem(placement: .largeTitle) { Heading(title, size: 34, relativeTo: .largeTitle).frame(maxWidth: .infinity, alignment: .leading) } }
        #else
        titled
        #endif
    }

    /// For a screen with a heading of its own.
    @ViewBuilder func withoutBar() -> some View {
        #if os(iOS)
        toolbarVisibility(.hidden, for: .navigationBar)
        #else
        self
        #endif
    }

    /// A card that a save page grows out of.
    @ViewBuilder func growthSource(_ id: OpenSave.Source, in cards: Namespace.ID) -> some View {
        #if os(iOS)
        matchedTransitionSource(id: id, in: cards) { $0.clipShape(SaveCard.shape) }
        #else
        self
        #endif
    }

    func growing(from id: OpenSave.Source, in cards: Namespace.ID) -> some View { modifier(Growing(id: id, cards: cards)) }

    @ViewBuilder func withoutTabs() -> some View {
        #if os(iOS)
        toolbarVisibility(.hidden, for: .tabBar)
        #else
        self
        #endif
    }
}

private struct Growing: ViewModifier {
    let id: OpenSave.Source
    let cards: Namespace.ID
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        #if os(iOS)
        if reduceMotion { content } else { content.navigationTransition(.zoom(sourceID: id, in: cards)) }
        #else
        content
        #endif
    }
}

/// Saves Fond hasn't read yet. Above the sections, because they don't have a category to be found under.
struct ReadingBar: View {
    let saves: [Save]

    var body: some View {
        QuietBar(title: saves.count == 1 ? saves[0].headline : "Looking at \(saves.count) new saves") { Text(saves[0].savedAt, format: .relative(presentation: .named)) }
    }
}

/// Something about the board that isn't a card.
struct QuietBar<Detail: View>: View {
    let title: String
    @ViewBuilder let detail: Detail

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack { words; Spacer(); detail.font(.subheadline) }
            VStack(alignment: .leading) { words; detail.font(.subheadline) }
        }
        .quietBar()
    }

    private var words: some View { Text(verbatim: title).font(.headline) }
}

/// Instead of looking stuck: today's limit is reached, and the saves are safe.
struct PausedBar: View {
    let why: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("Reading is paused").font(.headline)
            Text(verbatim: why).font(.subheadline)
        }
        .quietBar()
    }
}

private extension View {
    func quietBar() -> some View {
        foregroundStyle(QuietText())
            .padding(.horizontal, 18)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
            .background(.fill.tertiary, in: SaveCard.shape)
            .accessibilityElement(children: .combine)
    }
}

/// The board before anything is on it.
struct FirstSave: View {
    let width: CGFloat
    let addLink: () -> Void
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL

    var body: some View {
        let isConnected = session.me?.instagram != nil
        VStack(alignment: .leading, spacing: 20) {
            if width > 0 {
                FittedName(fit: NameFitCache.fit("Your first save lands here", isGuess: false, width: width - 36, sizes: .init(ideal: 72, smallest: 30, largest: 110)))
                    .padding(18)
                    .frame(width: width, alignment: .leading)
                    .foregroundStyle(FondKit.Category.travelSpot.style(.text))
                    .background(FondKit.Category.travelSpot.style(.card), in: .rect(cornerRadius: 26, style: .continuous))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Your first save lands here")
            }
            if isConnected {
                Text("On Instagram, save a reel to the collection you share with Fond. It shows up here, sorted, about a minute later.")
                Button { openURL(URL(string: "https://www.instagram.com/")!) } label: { Text("Open Instagram").frame(maxWidth: .infinity) }
                    .mainButton()
            } else {
                Text("Add a link to a recipe, a restaurant or anything else on the web. For what you save on Instagram, connect your account in Settings.")
                Button(action: addLink) { Text("Add a link").frame(maxWidth: .infinity) }.mainButton()
            }
        }
    }
}

/// Columns of cards with their own heights. Each card goes in the shortest column, so the newest stay on top.
struct Masonry: Layout {
    let columns: Int
    let gap: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 0
        return CGSize(width: width, height: places(of: subviews, width: width).height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let (points, _) = places(of: subviews, width: bounds.width)
        for (subview, point) in zip(subviews, points) {
            subview.place(at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y), proposal: ProposedViewSize(width: columnWidth(bounds.width), height: nil))
        }
    }

    private func columnWidth(_ width: CGFloat) -> CGFloat { max(0, (width - gap * CGFloat(columns - 1)) / CGFloat(columns)) }

    private func places(of subviews: Subviews, width: CGFloat) -> (points: [CGPoint], height: CGFloat) {
        let column = columnWidth(width)
        let (picked, height) = Self.arrange(subviews.map { $0.sizeThatFits(ProposedViewSize(width: column, height: nil)).height }, columns: columns, gap: gap)
        return (picked.map { CGPoint(x: CGFloat($0.column) * (column + gap), y: $0.y) }, height)
    }

    static func arrange(_ heights: [CGFloat], columns: Int, gap: CGFloat) -> (cards: [(column: Int, y: CGFloat)], height: CGFloat) {
        var ends = [CGFloat](repeating: 0, count: columns)
        let cards = heights.map { height in
            // Left wins when they're about even, so a hair's difference doesn't swap the order.
            let column = ends.indices.first { ends[$0] <= ends.min()! + 1 }!
            defer { ends[column] += height + gap }
            return (column, ends[column])
        }
        return (cards, max(0, ends.max()! - gap))
    }
}

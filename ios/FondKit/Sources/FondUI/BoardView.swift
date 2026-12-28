import FondKit
import SwiftUI

/// Everything saved, by category.
struct BoardView: View {
    @State private var list: SavesList
    @State private var problem: String?
    @State private var width: CGFloat = 0
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var isVoiceOverOn
    @Namespace private var cards

    private let margin: CGFloat = 16, gap: CGFloat = 8

    init(session: Session) { _list = State(initialValue: SavesList(session: session)) }

    var body: some View {
        NavigationStack {
            board
                .withoutBar()
                .navigationDestination(for: Save.self) { save in
                    SavePage(opened: save, list: list, problem: $problem).growing(from: save.id, in: cards, reduceMotion: reduceMotion)
                }
        }
        .overlay(alignment: .bottom) {
            if let undo = list.undo {
                UndoToast(undo: undo) { run { try await list.takeBack() } }
                    .id(undo.id)
                    .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.smooth(duration: 0.35), value: list.undo?.id)
        .task(id: list.undo?.id) { await letUndoPass() }
        .onChange(of: scenePhase) { if scenePhase == .background { run { try await list.finishUndo() } } }
        // On the stack and not the board, so that coming back from a save doesn't load everything again and lose the place.
        .task { await refresh() }
        .alert(for: $problem)
    }

    private var board: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 26) {
                VStack(spacing: 8) {
                    HStack {
                        Heading("Fond", size: 34, relativeTo: .largeTitle)
                        Spacer()
                        SettingsButton().labelStyle(.iconOnly).buttonStyle(.glass).buttonBorderShape(.circle).controlSize(.large)
                    }
                    if !list.reading.isEmpty { ReadingBar(saves: list.reading) }
                }
                if list.hasLoaded, list.saves.isEmpty { FirstSave(width: width) }
                if width > 0 { ForEach(list.sections, id: \.category) { section($0.category, $0.saves) } }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .padding(.horizontal, margin)
            .padding(.bottom, 26)
            .animation(.smooth(duration: 0.35), value: list.saves.map(\.id))
        }
        // Keeps the clock readable when cards pass under it.
        .safeAreaBar(edge: .top, spacing: 0) { Color.clear.frame(height: 0) }
        .scrollEdgeEffectStyle(.hard, for: .top)
        .overlay { if !list.hasLoaded, problem == nil { ProgressView() } }
        .refreshable { await refresh() }
    }

    private func section(_ category: FondKit.Category, _ saves: [Save]) -> some View {
        let columns = typeSize.isAccessibilitySize ? 1 : 2
        let cardWidth = (width - gap * CGFloat(columns - 1)) / CGFloat(columns)
        return VStack(alignment: .leading, spacing: 10) {
            Heading(category.name, size: 20, relativeTo: .title3)
            Masonry(columns: columns, gap: gap) {
                ForEach(saves, id: \.id) { save in
                    NavigationLink(value: save) { SaveCard(save: save, width: cardWidth) }
                        .buttonStyle(.plain)
                        .growthSource(save.id, in: cards)
                        .transition(reduceMotion ? .opacity : .scale(scale: 0.9).combined(with: .opacity))
                        // Again when another card has become the last one, for example because that was deleted.
                        .task(id: list.saves.last?.id) { problem = await problemWith { try await list.loadMore(at: save) } ?? problem }
                }
            }
        }
    }

    /// Undo stays for 5 seconds, and longer when it has to be found by listening.
    private func letUndoPass() async {
        guard let undo = list.undo else { return }
        AccessibilityNotification.Announcement(undo.message).post()
        try? await Task.sleep(for: .seconds(isVoiceOverOn ? 20 : 5))
        if !Task.isCancelled { run { try await list.finishUndo() } }
    }

    private func run(_ work: @escaping () async throws -> Void) {
        Task { problem = await problemWith(work) ?? problem }
    }

    private func refresh() async { problem = await problemWith { try await list.refresh() } }
}

private extension View {
    /// The board has its own heading.
    @ViewBuilder func withoutBar() -> some View {
        #if os(iOS)
        toolbarVisibility(.hidden, for: .navigationBar)
        #else
        self
        #endif
    }

    /// A card that a save page grows out of.
    @ViewBuilder func growthSource(_ id: Save.ID, in cards: Namespace.ID) -> some View {
        #if os(iOS)
        matchedTransitionSource(id: id, in: cards) { $0.clipShape(SaveCard.shape) }
        #else
        self
        #endif
    }

    @ViewBuilder func growing(from id: Save.ID, in cards: Namespace.ID, reduceMotion: Bool) -> some View {
        #if os(iOS)
        if reduceMotion { self } else { navigationTransition(.zoom(sourceID: id, in: cards)) }
        #else
        self
        #endif
    }
}

/// Saves Fond hasn't read yet. Above the sections, because they don't have a category to be found under.
struct ReadingBar: View {
    let saves: [Save]

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack { title; Spacer(); when }
            VStack(alignment: .leading) { title; when }
        }
        .foregroundStyle(QuietText())
        .padding(.horizontal, 18)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
        .background(.fill.tertiary, in: SaveCard.shape)
        .accessibilityElement(children: .combine)
    }

    private var title: some View { Text(verbatim: saves.count == 1 ? saves[0].headline : "Looking at \(saves.count) new saves").font(.headline) }
    private var when: some View { Text(saves[0].savedAt, format: .relative(presentation: .named)).font(.subheadline) }
}

/// The board before anything is on it.
struct FirstSave: View {
    let width: CGFloat
    @Environment(\.openURL) private var openURL

    var body: some View {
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
            Text("On Instagram, save a reel to the collection you share with Fond. It shows up here, sorted, about a minute later.")
            Button { openURL(URL(string: "https://www.instagram.com/")!) } label: { Text("Open Instagram").frame(maxWidth: .infinity) }
                .mainButton()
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

import FondKit
import SwiftUI

/// Everything saved, by category.
struct BoardView: View {
    @State private var list: SavesList
    @State private var problem: String?
    @State private var width: CGFloat = 0
    @Environment(\.dynamicTypeSize) private var typeSize

    private let margin: CGFloat = 16, gap: CGFloat = 8

    init(session: Session) { _list = State(initialValue: SavesList(session: session)) }

    var body: some View {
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
        }
        // Keeps the clock readable when cards pass under it.
        .safeAreaBar(edge: .top, spacing: 0) { Color.clear.frame(height: 0) }
        .scrollEdgeEffectStyle(.hard, for: .top)
        .overlay { if !list.hasLoaded, problem == nil { ProgressView() } }
        .refreshable { await refresh() }
        .task { await refresh() }
        .alert(for: $problem)
    }

    private func section(_ category: FondKit.Category, _ saves: [Save]) -> some View {
        let columns = typeSize.isAccessibilitySize ? 1 : 2
        let cardWidth = (width - gap * CGFloat(columns - 1)) / CGFloat(columns)
        return VStack(alignment: .leading, spacing: 10) {
            Heading(category.name, size: 20, relativeTo: .title3)
            Masonry(columns: columns, gap: gap) {
                ForEach(saves, id: \.id) { save in
                    SaveCard(save: save, width: cardWidth)
                        .task { problem = await problemWith { try await list.loadMore(at: save) } ?? problem }
                }
            }
        }
    }

    private func refresh() async { problem = await problemWith { try await list.refresh() } }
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

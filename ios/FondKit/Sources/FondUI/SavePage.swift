import FondKit
import SwiftUI

/// One save: its name as a poster, what it is, what you can do with it, what's good to know and where it is, then filing and notes.
struct SavePage: View {
    let opened: Save
    let list: SavesList
    @Binding var problem: String?
    @State private var isMoving = false
    @State private var isWriting = false
    /// The place that is being put right.
    @State private var finding: OnePlace?
    @State private var fixingCity: OnePlace?
    @Environment(Session.self) private var session
    @Environment(SavedMap.self) private var map
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    /// The list has the latest. A save that just left it stays readable until the page is closed.
    private var save: Save { list.latest(opened.id) ?? opened }
    private var onlyPlace: Place? { save.places.count == 1 ? save.places[0] : nil }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Poster(save: save)
                Group {
                    description
                    if !save.places.isEmpty || save.category == .recipe { actions }
                    if let onlyPlace, onlyPlace.isGuess { isThisThePlace(onlyPlace) }
                    if let missing = save.whatIsMissing {
                        Text(missing)
                        original
                    }
                    if save.recipe == nil { TipsSection(save: save) }
                    WhereSection(save: save) { finding = OnePlace($0) }
                    facts
                    RecipeSection(save: save)
                    if save.recipe != nil { TipsSection(save: save) }
                    filing
                    if save.whatIsMissing == nil { original }
                    Text(verbatim: save.origin()).font(.subheadline).foregroundStyle(QuietText())
                }
                .padding(.horizontal, 16)
            }
            .padding(.bottom, 26)
        }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu("More", systemImage: "ellipsis") {
                    // Also for a place that isn't a guess: the creator or an earlier pick can be wrong too.
                    if let onlyPlace { Button("Find another place", systemImage: "mappin.and.ellipse") { finding = OnePlace(onlyPlace) } }
                    Button("Delete", systemImage: "trash", role: .destructive) {
                        dismiss()
                        run { try await list.delete(save) }
                    }
                }
            }
        }
        .sheet(isPresented: $isMoving) { MoveSheet(current: save.category) { category in run { try await list.move(save, to: category) } } }
        .sheet(isPresented: $isWriting) { NoteSheet(note: save.note ?? "") { note in run { try await list.setNote(save, note) } } }
        .sheet(item: $finding) { item in
            FindPlaceSheet(place: item.place) { name, city, id in run { try await list.correctPlace(save, item.place, name: name, city: city, applePlaceID: id) } }
        }
        .sheet(item: $fixingCity) { item in CitySheet(city: item.place.city?.value ?? "") { city in run { try await list.correctCity(save, item.place, city) } } }
        // Again when a place was put right. Without a connection there's just no map.
        .task(id: save.places) { if save.state != .reading { try? await map.lookUp(save) } }
        .sensoryFeedback(.success, trigger: save.done) { $1 }
    }

    // MARK: Parts

    @ViewBuilder private var description: some View {
        if let about = save.about {
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: about)
                Text("Fond's summary of the \(save.kind)").font(.subheadline).foregroundStyle(QuietText())
            }
            .accessibilityElement(children: .combine)
        }
    }

    private var actions: some View {
        SideBySide {
            if let onlyPlace {
                Button { openInMaps(onlyPlace) } label: { Label("Open in Maps", systemImage: "arrow.triangle.turn.up.right.diamond.fill").frame(maxWidth: .infinity) }.mainButton()
            }
            Button { run { try await list.setDone(save, !save.done) } } label: {
                Label(save.category == .recipe ? "Cooked it" : "Been there", systemImage: save.done ? "checkmark.circle.fill" : "circle").frame(maxWidth: .infinity)
            }
            .secondButton()
            .accessibilityAddTraits(save.done ? .isSelected : [])
        }
    }

    private func isThisThePlace(_ place: Place) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text("Is this the place?").font(.headline)
                Text(save.website == nil ? "Fond worked it out. Nobody says it in the post." : "Fond worked it out. The page doesn't say it.").font(.subheadline).foregroundStyle(QuietText())
            }
            yesOrAnother(place)
        }
        .padding(16)
        .background(.fill.quaternary, in: SaveCard.shape)
    }

    private func yesOrAnother(_ place: Place) -> some View {
        SideBySide {
            Button { run { try await list.confirmPlace(save, place) } } label: { Text("Yes, it is").frame(maxWidth: .infinity) }.secondButton()
            Button { finding = OnePlace(place) } label: { Text("Find another").frame(maxWidth: .infinity) }.secondButton()
        }
    }

    /// One of several places: a tap opens Maps, and the rest is under the dots. A guess asks right away instead.
    private func placeRow(_ place: Place) -> some View {
        VStack(spacing: 0) {
            HStack(alignment: .top, spacing: 0) {
                Button { openInMaps(place) } label: {
                    VStack(spacing: 0) {
                        Row(place.headline, value: place.whereItIs, symbol: "arrow.triangle.turn.up.right.diamond.fill")
                        let tips = save.tips(for: place)
                        if !tips.isEmpty { PlaceTips(save: save, tips: tips).padding(EdgeInsets(top: -4, leading: 16, bottom: 13, trailing: 0)) }
                    }
                    .contentShape(.rect)
                }
                    .accessibilityHint("Opens Maps")
                if !place.isGuess || map.isOnMap(save, place) {
                    Menu {
                        if map.isOnMap(save, place) { Button("Show on map", systemImage: "map") { map.show(save, place) } }
                        if !place.isGuess { Button("Find another place", systemImage: "mappin.and.ellipse") { finding = OnePlace(place) } }
                        if place.canFixCity { Button("Fix the city", systemImage: "building.2") { fixingCity = OnePlace(place) } }
                    } label: {
                        Image(systemName: "ellipsis").dynamicTypeSize(...DynamicTypeSize.accessibility1).frame(width: 44, height: 50).contentShape(.rect)
                    }
                    .accessibilityLabel(Text(verbatim: ["More for \(place.name)", place.whereItIs].compactMap(\.self).joined(separator: ", ")))
                }
            }
            if place.isGuess { yesOrAnother(place).padding([.horizontal, .bottom], 16).padding(.top, 2) }
        }
    }

    private func openInMaps(_ place: Place) { openURL(place.mapsLink(in: session.me?.mapsApp ?? .apple)) }

    /// The map says where it is, so next to it only what may need putting right.
    private var shownFacts: [(text: String, source: String, canFix: Bool)] {
        if let onlyPlace, map.spot(save, onlyPlace) != nil { save.facts.filter(\.canFix) } else { save.facts }
    }

    @ViewBuilder private var facts: some View {
        if save.places.count > 1 {
            RowGroup {
                ForEach(save.places, id: \.foundAs) { placeRow($0) }
            }
            if save.tipGroups.isEmpty, save.places.contains(where: { !save.tips(for: $0).isEmpty }) { TipsNote(save: save) }
            if save.places.contains(where: \.isGuess) {
                Text("Fond worked out the ones that say “Probably”. Nobody says them in the post.").font(.subheadline).foregroundStyle(QuietText())
            }
        } else if !shownFacts.isEmpty {
            RowGroup {
                ForEach(Array(shownFacts.enumerated()), id: \.offset) { _, fact in
                    if fact.canFix {
                        Button { fixingCity = onlyPlace.map(OnePlace.init) } label: { Row(fact.text, value: "\(fact.source) · Fix", symbol: "chevron.right") }
                    } else {
                        Row(fact.text, value: fact.source).accessibilityElement(children: .combine)
                    }
                }
            }
        }
    }

    private var filing: some View {
        RowGroup {
            if let onlyPlace, !onlyPlace.isGuess, map.isMissing(save, onlyPlace) { Button { finding = OnePlace(onlyPlace) } label: { Row("Find it on the map", value: nil, symbol: "magnifyingglass") } }
            Button { isMoving = true } label: { Row(save.category.name, value: "Move", symbol: "chevron.right") }
            Button { isWriting = true } label: { Row(save.note ?? "Add a note", value: save.note == nil ? nil : "Edit", symbol: "chevron.right") }
        }
    }

    @ViewBuilder private var original: some View {
        if let link = save.link {
            let isOnInstagram = link.host().map { $0 == "instagram.com" || $0.hasSuffix(".instagram.com") } ?? false
            Link(destination: link) { Text(save.website != nil ? "Open page" : isOnInstagram ? "View on Instagram" : "Open the post").frame(maxWidth: .infinity) }.secondButton()
        }
    }

    /// The board shows what went wrong, because this page may be closed by then.
    private func run(_ work: @escaping () async throws -> Void) {
        Task { problem = await problemWith(work) ?? problem }
    }
}

/// For a sheet about one place.
private struct OnePlace: Identifiable {
    let place: Place
    var id: String { place.foundAs }
    init(_ place: Place) { self.place = place }
}

/// The name across the whole width, up to the top edge of the screen.
private struct Poster: View {
    let save: Save
    @State private var width: CGFloat = 0
    /// Room for the clock and the buttons.
    private let above: CGFloat = 40

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if width > 0 {
                if let picture = save.picture { SavePicture(url: picture, width: width, height: 200).clipShape(SaveCard.shape) }
                FittedName(fit: NameFitCache.fit(save.name, isGuess: save.isGuess, width: width, sizes: save.picture == nil ? .poster(for: save.name) : .posterWithPicture))
            }
            if let detail = save.detail { Text(verbatim: detail).font(.title3.weight(.semibold)) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .padding(EdgeInsets(top: above, leading: 16, bottom: 20, trailing: 16))
        .foregroundStyle(save.category.style(.text))
        .background(alignment: .bottom) {
            // Taller than the poster, so pulling the page down shows more of the colour.
            Rectangle().fill(save.category.style(save.isGuess ? .guessedCard : .card)).padding(.top, -1000)
        }
        .overlay(alignment: .bottom) {
            if save.isGuess { Line().stroke(save.category.style(.guessedEdge), style: StrokeStyle(lineWidth: 2, dash: [5, 4])).frame(height: 2) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: [save.headline, save.detail].compactMap(\.self).joined(separator: ", ")))
        .accessibilityAddTraits(.isHeader)
    }

    private struct Line: Shape {
        func path(in rect: CGRect) -> Path { Path { $0.move(to: CGPoint(x: rect.minX, y: rect.midY)); $0.addLine(to: CGPoint(x: rect.maxX, y: rect.midY)) } }
    }
}

struct MoveSheet: View {
    let current: FondKit.Category
    let move: (FondKit.Category) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List(FondKit.Category.allCases, id: \.self) { category in
                Button {
                    move(category)
                    dismiss()
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: category.symbol)
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(category.style(.text))
                            .frame(width: 34, height: 34)
                            .background(category.style(.card), in: .rect(cornerRadius: 9, style: .continuous))
                            .accessibilityHidden(true)
                        Text(category.name).fontWeight(category == current ? .semibold : .regular)
                        Spacer()
                        if category == current { Image(systemName: "checkmark").fontWeight(.semibold).accessibilityHidden(true) }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(category == current ? .isSelected : [])
            }
            .navigationTitle("Move to")
            .smallTitle()
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
        }
        .presentationDetents([.fraction(0.62), .large])
    }
}

struct NoteSheet: View {
    @State var note: String
    let keep: (String) -> Void
    @FocusState private var isWriting: Bool
    @Environment(\.dismiss) private var dismiss

    /// What the server takes.
    private let longest = 2000

    var body: some View {
        NavigationStack {
            ScrollView {
                TextField("Note", text: $note, prompt: Text("What do you want to remember?"), axis: .vertical).focused($isWriting).padding(20)
            }
            .navigationTitle("Note")
            .smallTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") {
                        keep(note)
                        dismiss()
                    }
                }
            }
        }
        .onAppear { isWriting = true }
        .onChange(of: note) { if note.utf16.count > longest { note = String(decoding: note.utf16.prefix(longest), as: UTF16.self) } }
        .presentationDetents([.medium, .large])
    }
}

// MARK: Pieces

/// Rows on one grey card, with thin lines between them.
struct RowGroup<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) {
            Group(subviews: content) { rows in
                ForEach(rows) { row in
                    if row.id != rows.first?.id { Divider().padding(.leading, 16) }
                    row
                }
            }
        }
        .buttonStyle(.plain)
        .background(.fill.quaternary, in: SaveCard.shape)
    }
}

/// Left: the fact. Right: where it came from, or what you can do.
struct Row: View {
    let text: String
    let value: String?
    let symbol: String?

    init(_ text: String, value: String?, symbol: String? = nil) { (self.text, self.value, self.symbol) = (text, value, symbol) }

    var body: some View {
        HStack(spacing: 8) {
            ViewThatFits(in: .horizontal) {
                HStack { words; Spacer(minLength: 12); source }.lineLimit(1)
                VStack(alignment: .leading, spacing: 2) { words; source }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if let symbol { Image(systemName: symbol).font(.footnote.weight(.semibold)).foregroundStyle(QuietText()).accessibilityHidden(true) }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(minHeight: 50)
        .contentShape(.rect)
    }

    private var words: some View { Text(verbatim: text).multilineTextAlignment(.leading) }
    @ViewBuilder private var source: some View { if let value { Text(verbatim: value).font(.subheadline).foregroundStyle(QuietText()) } }
}

/// Two buttons next to each other, or below each other when their words don't fit.
struct SideBySide<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { content }.lineLimit(1)
            VStack(spacing: 8) { content }
        }
    }
}

/// "Deleted …" with Undo. Goes away by itself.
struct UndoToast: View {
    let undo: SavesList.Undo
    let takeBack: () -> Void

    var body: some View {
        HStack {
            Text(verbatim: undo.message).lineLimit(2)
            Spacer(minLength: 12)
            Button("Undo", action: takeBack).fontWeight(.bold).padding(.horizontal, 12).frame(minHeight: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.background)
        .padding(.leading, 22)
        .padding(.trailing, 10)
        .padding(.vertical, 5)
        .background(.primary, in: .rect(cornerRadius: 27, style: .continuous))
        // Any larger and only the first letters of the name would fit. VoiceOver reads all of it.
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .shadow(color: .black.opacity(0.25), radius: 12, y: 8)
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
    }
}

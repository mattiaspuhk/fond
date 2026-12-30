import FondKit
import MapKit
import SwiftUI

/// Every saved place that is on Apple's map. Only Apple's data belongs on this screen: Google's terms don't allow its own next to it.
struct SavedMapView: View {
    let list: SavesList
    let map: SavedMap
    @Binding var problem: String?
    @State private var filter = SavedMap.Filter()
    @State private var camera = MapCameraPosition.automatic
    @State private var region: MKCoordinateRegion?
    @State private var size = CGSize.zero
    @State private var tapped: SavedMap.Pin.ID?
    @State private var finding: SavedMap.Entry?
    /// Someone asked to see one place, so the map doesn't move to all of them as they come in.
    @State private var staysPut = false
    @State private var path = NavigationPath()
    /// Fond couldn't be reached, in words.
    @State private var notLoaded: String?
    /// Apple Maps couldn't be reached.
    @State private var isCutOff = false
    @Namespace private var cards
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        NavigationStack(path: $path) {
            theMap
                .withoutBar()
                .navigationTitle("Map")
                .navigationDestination(for: Missing.self) { _ in MissingPlaces(map: map, filter: filter) { confirm($0, $1) } find: { finding = $0 } }
                .opensSaves(of: list, growingIn: cards, problem: $problem)
        }
        // Every time the tab opens, because there may be new saves.
        .task { await load() }
        .task(id: LookUp(filter: filter, isOpen: map.waiting(filter) > 0 && finding == nil && !isCutOff)) { await lookUp() }
        .onChange(of: map.shown, initial: true) { showWhatTheyAskedFor() }
        .sheet(item: $finding) { entry in
            FindPlaceSheet(place: entry.place, title: entry.isPicked ? "Find another" : "Find it on the map") { name, city, id in
                run { try await list.correctPlace(entry.save, entry.place, name: name, city: city, applePlaceID: id) }
            }
        }
    }

    private var theMap: some View {
        let pins = map.pins(filter)
        let named = named(pins)
        return Map(position: $camera, selection: $tapped) {
            ForEach(pins) { pin in
                Annotation(coordinate: pin.spot.coordinate) { PinView(pin: pin, hasName: named.contains(pin.id)) } label: { Text(verbatim: pin.label) }
                    .tag(pin.id)
            }
            .annotationTitles(.hidden) // only read out
        }
        // As pins come in, until someone moves the map themselves.
        .onChange(of: pins.map(\.id)) { if !camera.positionedByUser, !staysPut { show(pins) } }
        .onChange(of: filter) {
            guard map.toShow == nil, tapped == nil else { return }
            staysPut = false
            show(pins)
        }
        .onMapCameraChange(frequency: .onEnd) { region = $0.region }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
        .safeAreaInset(edge: .top, spacing: 0) { FilterBar(map: map, filter: $filter) }
        .safeAreaInset(edge: .bottom, spacing: 0) { status }
        .overlay { if map.hasLoaded, map.entries.isEmpty { nothingYet } }
        .sheet(item: Binding { pins.first { $0.id == tapped } } set: { tapped = $0?.id }) { pin in
            PinSheet(pin: pin) { entry in
                tapped = nil
                path.append(OpenSave(save: entry.save, from: nil))
            } confirm: { entry in
                tapped = nil
                confirm(entry, pin.spot)
            } findAnother: { entry in
                tapped = nil
                finding = entry
            }
        }
    }

    private var nothingYet: some View {
        ContentUnavailableView("No places yet", systemImage: "map", description: Text("Save a reel about a restaurant or a view, and it shows up here."))
            .background(.background)
    }

    /// With room around them, because names stick out from where a pin is.
    private func show(_ pins: [SavedMap.Pin]) {
        guard let first = pins.first else { return }
        let points = pins.map { MKMapPoint($0.spot.coordinate) }
        var all = MKMapRect(around: points)
        // An iPhone can't show Europe and America at once, only the sea between them. So where most of the pins are.
        if all.width > MKMapSize.world.width / 5 {
            let groups = points.map { middle in points.filter { $0.distance(to: middle) < 2_000_000 } }
            all = MKMapRect(around: groups.max { $0.count < $1.count }!)
        }
        let street = 1500 * MKMapPointsPerMeterAtLatitude(first.spot.coordinate.latitude)
        withAnimation(reduceMotion ? nil : .smooth) { camera = .rect(all.insetBy(dx: -max(all.width * 0.45, street), dy: -max(all.height * 0.2, street))) }
    }

    /// The sheet covers more than half of the map, so the pin goes in the upper part.
    private func showAboveItsSheet(_ pin: SavedMap.Pin) {
        let middle = MKMapPoint(pin.spot.coordinate)
        let width = 2000 * MKMapPointsPerMeterAtLatitude(pin.spot.coordinate.latitude), height = width * 1.8
        camera = .rect(MKMapRect(x: middle.x - width / 2, y: middle.y - height * 0.18, width: width, height: height))
    }

    /// "Show on map" on a save's page.
    private func showWhatTheyAskedFor() {
        guard let shown = map.shown else { return }
        (filter, path, finding, staysPut) = (.init(), .init(), nil, true)
        switch shown {
        case .looking: tapped = nil
        case .at(let id):
            if let pin = map.pins(.init()).first(where: { $0.id == id }) { showAboveItsSheet(pin) }
            tapped = id
            map.stopShowing()
        case .gone:
            problem = "Apple Maps doesn't have this place any more. You can find another on the save's page."
            map.stopShowing()
        }
    }

    // MARK: What isn't on the map

    @ViewBuilder private var status: some View {
        let (missing, waiting, all) = (map.missing(filter).count, map.waiting(filter), map.entries(filter).count)
        VStack(alignment: .trailing, spacing: 8) {
            if let notLoaded {
                Button { Task { await load() } } label: { Text("\(Text(verbatim: notLoaded)) \(Text("Try again").underline())").multilineTextAlignment(.leading).pill() }
            } else if isCutOff {
                Button { isCutOff = false } label: { Text("Apple Maps can't be reached. \(Text("Try again").underline())").multilineTextAlignment(.leading).pill() }
            } else if !map.hasLoaded {
                Text("Getting your places").pill()
            } else if waiting > 0 {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Looked up \(all - waiting) of \(all) places")
                    if map.isWaiting { Text("Apple allows only some each minute").font(.footnote).fontWeight(.regular) }
                }
                .pill()
                .accessibilityElement(children: .combine)
            }
            if missing > 0 {
                Button { path.append(Missing()) } label: {
                    HStack(spacing: 6) {
                        Text("\(missing) not on the map")
                        Image(systemName: "chevron.right").font(.caption.weight(.bold)).accessibilityHidden(true)
                    }
                    .pill()
                }
            }
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.horizontal, 16)
        .padding(.bottom, 12)
    }

    private struct Missing: Hashable {}
    private struct LookUp: Equatable { let filter: SavedMap.Filter, isOpen: Bool }

    private func load() async {
        notLoaded = nil
        notLoaded = await problemWith { try await map.load() }
    }

    /// Not while someone is searching for a place themselves, so that they get Apple's answers first.
    private func lookUp() async {
        guard finding == nil, !isCutOff else { return }
        do { try await map.lookUp(filter) } catch { isCutOff = !Task.isCancelled }
    }

    private func confirm(_ entry: SavedMap.Entry, _ spot: Spot) { run { try await list.confirmPlace(entry.save, entry.place, applePlaceID: spot.id) } }

    private func run(_ work: @escaping () async throws -> Void) {
        Task { problem = await problemWith(work) ?? problem }
    }

    // MARK: Names

    /// Pins with room for their name. The others only show their symbol until someone zooms in.
    /// From south to north, because the map draws the southern ones on top, where they would cover a name.
    private func named(_ pins: [SavedMap.Pin]) -> Set<SavedMap.Pin.ID> {
        guard let region, size.width > 0 else { return [] }
        var onTop: [CGRect] = [], named: Set<SavedMap.Pin.ID> = []
        for pin in pins.sorted(by: { $0.spot.coordinate.latitude < $1.spot.coordinate.latitude }) {
            let x = (pin.spot.coordinate.longitude - region.center.longitude) / region.span.longitudeDelta * size.width
            let y = (pin.spot.coordinate.latitude - region.center.latitude) / region.span.latitudeDelta * size.height
            func frame(_ size: CGSize) -> CGRect { CGRect(x: x - size.width / 2, y: y - size.height / 2, width: size.width, height: size.height) }
            let whole = frame(PinView.size(of: pin, typeSize))
            let fits = !onTop.contains(where: whole.intersects)
            if fits { named.insert(pin.id) }
            onTop.append(fits ? whole : frame(CGSize(width: whole.height, height: whole.height)))
        }
        return named
    }
}

private extension SavedMap.Pin {
    /// For VoiceOver.
    var label: String { [entry.place.headline, entry.place.whereItIs, entry.save.category.name, isPicked ? nil : "spot not confirmed"].compactMap(\.self).joined(separator: ", ") }
}

private extension MKMapRect {
    init(around points: [MKMapPoint]) { self = points.reduce(.null) { $0.union(MKMapRect(origin: $1, size: .init())) } }
}

/// The category's symbol and the name from the post, never Apple's. Pale and dashed until someone said it's the right spot.
/// "Probably" is about the name, as everywhere else: it goes before a guess.
private struct PinView: View {
    let pin: SavedMap.Pin
    let hasName: Bool

    static let widest: CGFloat = 240
    @Environment(\.dynamicTypeSize) private var typeSize
    private var size: CGFloat { Self.textSize(typeSize) }

    private static func textSize(_ typeSize: DynamicTypeSize) -> CGFloat { typeSize.isAccessibilitySize ? 20 : 14 }

    /// With its name.
    static func size(of pin: SavedMap.Pin, _ typeSize: DynamicTypeSize) -> CGSize {
        let text = textSize(typeSize)
        let name = MonaSans.measure(pin.entry.place.name, size: text, weight: 800, width: 88)
        let guess = pin.entry.place.isGuess ? MonaSans.measure("Probably ", size: text, weight: 400, width: 88) : 0
        return CGSize(width: min(widest, name + guess + 28 + text) + 4, height: text + 26)
    }
    private static let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)

    var body: some View {
        let category = pin.entry.save.category
        HStack(spacing: 6) {
            Image(systemName: category.symbol).font(.system(size: size - 1, weight: .semibold))
            if hasName { name.lineLimit(1) }
        }
        .padding(.horizontal, hasName ? 10 : 7)
        .padding(.vertical, 7)
        .frame(maxWidth: Self.widest)
        .fixedSize()
        .foregroundStyle(category.style(.text))
        .background(category.style(pin.isPicked ? .card : .guessedCard), in: Self.shape)
        .overlay {
            if pin.isPicked { Self.shape.strokeBorder(.background, lineWidth: 2) } else { Self.shape.strokeBorder(category.style(.guessedEdge), style: StrokeStyle(lineWidth: 2, dash: [5, 4])) }
        }
        .shadow(color: .black.opacity(0.25), radius: 5, y: 3)
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: pin.label))
        .accessibilityAddTraits(.isButton)
    }

    private var name: Text {
        let name = Text(verbatim: pin.entry.place.name).font(Font(MonaSans.font(size: size, weight: 800, width: 88)))
        if !pin.entry.place.isGuess { return name }
        let guess = Text(verbatim: "Probably ").font(Font(MonaSans.font(size: size, weight: 400, width: 88)))
        return Text("\(guess)\(name)")
    }
}

private struct FilterBar: View {
    let map: SavedMap
    @Binding var filter: SavedMap.Filter

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(map.categories, id: \.self) { category in
                    let isOn = filter.category == category
                    Button { filter.category = isOn ? nil : category } label: { Label(category.name, systemImage: category.symbol).pill(isOn: isOn) }
                        .accessibilityAddTraits(isOn ? .isSelected : [])
                }
                if !map.cities.isEmpty {
                    Menu {
                        Picker("City", selection: $filter.city) {
                            Text("All cities").tag(String?.none)
                            ForEach(map.cities, id: \.self) { Text(verbatim: $0).tag(String?.some($0)) }
                        }
                    } label: {
                        HStack(spacing: 6) {
                            if let city = filter.city { Text(verbatim: city) } else { Text("All cities") }
                            Image(systemName: "chevron.down").font(.caption.weight(.bold)).accessibilityHidden(true)
                        }
                        .pill(isOn: filter.city != nil)
                    }
                }
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
        .scrollIndicators(.hidden)
    }
}

private extension View {
    /// Glass over the map, or black when it's on.
    func pill(isOn: Bool = false) -> some View {
        font(.subheadline.weight(.semibold))
            // Any larger and the pills would cover the map.
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(minHeight: 44)
            .foregroundStyle(isOn ? AnyShapeStyle(.background) : AnyShapeStyle(.primary))
            .background { if isOn { RoundedRectangle(cornerRadius: 22).fill(.primary) } }
            .glassEffect(isOn ? .identity : .regular, in: .rect(cornerRadius: 22))
            .contentShape(.rect)
    }
}

/// What was saved about a spot, and then Apple's own card of it.
private struct PinSheet: View {
    let pin: SavedMap.Pin
    let open: (SavedMap.Entry) -> Void
    let confirm: (SavedMap.Entry) -> Void
    let findAnother: (SavedMap.Entry) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var height: CGFloat = 0
    @ScaledMetric(relativeTo: .title2) private var nameSize: CGFloat = 20

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(spacing: 8) { ForEach(pin.entries) { entry in card(entry) } }
                    .padding(16)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            // As tall as it has to be, as long as something of Apple's card shows.
            .frame(maxHeight: height)
            .layoutPriority(1)
            if let item = pin.spot.item { AppleCard(item: item) { dismiss() }.frame(minHeight: 170).ignoresSafeArea(edges: .bottom) }
        }
        .padding(.top, 12)
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.fraction(0.62), .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(.background) // glass over a map is hard to read
    }

    private func card(_ entry: SavedMap.Entry) -> some View {
        let category = entry.save.category
        return VStack(alignment: .leading, spacing: 12) {
            name(entry)
            if !entry.isPicked {
                Text("Apple Maps has one place with this name here. Is it the right spot?").font(.subheadline).foregroundStyle(category.style(.text))
                SideBySide {
                    Button { confirm(entry) } label: { Text("Yes, it is").frame(maxWidth: .infinity) }.secondButton()
                    Button { findAnother(entry) } label: { Text("Find another").frame(maxWidth: .infinity) }.secondButton()
                }
            }
            Button { open(entry) } label: { Text("Open save").frame(maxWidth: .infinity) }.mainButton()
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(category.style(entry.isPicked ? .card : .guessedCard), in: SaveCard.shape)
        .overlay { if !entry.isPicked { SaveCard.shape.strokeBorder(category.style(.guessedEdge), style: StrokeStyle(lineWidth: 2, dash: [5, 4])) } }
    }

    private func name(_ entry: SavedMap.Entry) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: entry.place.headline).font(Font(MonaSans.font(size: nameSize, weight: 850, width: 88)))
            if let place = entry.place.whereItIs { Text(verbatim: place).font(.subheadline.weight(.semibold)) }
        }
        .foregroundStyle(entry.save.category.style(.text))
        .accessibilityElement(children: .combine)
    }
}

#if os(iOS)
private struct AppleCard: UIViewControllerRepresentable {
    let item: MKMapItem
    let close: () -> Void

    func makeCoordinator() -> Closer { Closer(close: close) }
    func makeUIViewController(context: Context) -> MKMapItemDetailViewController {
        let card = MKMapItemDetailViewController(mapItem: item, displaysMap: false)
        card.delegate = context.coordinator
        return card
    }
    func updateUIViewController(_ card: MKMapItemDetailViewController, context: Context) {}

    final class Closer: NSObject, MKMapItemDetailViewControllerDelegate {
        let close: () -> Void
        init(close: @escaping () -> Void) { self.close = close }
        func mapItemDetailViewControllerDidFinish(_ card: MKMapItemDetailViewController) { close() }
    }
}
#else
private struct AppleCard: View {
    let item: MKMapItem
    let close: () -> Void
    var body: some View { EmptyView() }
}
#endif

/// Places Apple's map doesn't surely have. When it has something that could be it, this asks. Otherwise a tap leads to picking the right one.
private struct MissingPlaces: View {
    let map: SavedMap
    let filter: SavedMap.Filter
    let confirm: (SavedMap.Entry, Spot) -> Void
    let find: (SavedMap.Entry) -> Void

    var body: some View {
        let missing = map.missing(filter).map { (entry: $0, maybe: map.suggestions(for: $0)) }
        let (asked, rest) = (missing.filter { !$0.maybe.isEmpty }, missing.filter(\.maybe.isEmpty))
        ScrollView {
            // Lazy, so only the maps on screen are loaded.
            LazyVStack(alignment: .leading, spacing: 16) {
                if map.waiting(filter) > 0 { Text("\(map.waiting(filter)) more are still being looked up.").foregroundStyle(QuietText()) }
                if !asked.isEmpty {
                    Text("Apple Maps may have these under another name, or more than once. They go on the map when you say which one it is.").foregroundStyle(QuietText())
                    ForEach(asked, id: \.entry.id) { item in
                        IsItThisOne(entry: item.entry, spots: item.maybe) { confirm(item.entry, $0) } findAnother: { find(item.entry) }
                    }
                }
                if !rest.isEmpty {
                    Text("Fond didn't find these on Apple Maps. Tap one to look for it yourself.").foregroundStyle(QuietText())
                    RowGroup {
                        ForEach(rest, id: \.entry.id) { item in
                            Button { find(item.entry) } label: { Row(item.entry.place.headline, value: item.entry.place.whereItIs, symbol: "magnifyingglass") }
                                .accessibilityHint("Finds it on the map")
                        }
                    }
                }
            }
            .font(.subheadline)
            .padding(16)
        }
        .overlay { if missing.isEmpty { ContentUnavailableView("Everything is on the map", systemImage: "checkmark.circle") } }
        .bigTitle("Not on the map")
    }
}

/// One saved place, and what Apple Maps has that could be it. Apple's names and addresses only ever stand next to its map.
private struct IsItThisOne: View {
    let entry: SavedMap.Entry
    let spots: [Spot]
    let confirm: (Spot) -> Void
    let findAnother: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    /// Below each other when the text is too large for next to each other.
    private var row: AnyLayout { typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 10)) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: entry.place.headline).font(.headline)
                if let place = entry.place.whereItIs { Text(verbatim: place).foregroundStyle(QuietText()) }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            smallMap
            if spots.count == 1, let item = spots[0].item {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Is it this one?").foregroundStyle(QuietText())
                    NameAndAddress(item: item)
                }
                .accessibilityElement(children: .combine)
                SideBySide {
                    Button { confirm(spots[0]) } label: { Text("Yes, it is").frame(maxWidth: .infinity) }.secondButton()
                    Button(action: findAnother) { Text("Find another").frame(maxWidth: .infinity) }.secondButton()
                }
            } else {
                Text("Is it one of these?").foregroundStyle(QuietText())
                ForEach(Array(spots.enumerated()), id: \.element.id) { i, spot in
                    if let item = spot.item {
                        Button { confirm(spot) } label: {
                            row {
                                Text(verbatim: "\(i + 1)").fontWeight(.bold).monospacedDigit()
                                NameAndAddress(item: item).frame(maxWidth: .infinity, alignment: .leading).multilineTextAlignment(.leading)
                                Text("This one").fontWeight(.semibold)
                            }
                            .padding(12)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .background(.fill.tertiary, in: .rect(cornerRadius: 12, style: .continuous))
                    }
                }
                Button(action: findAnother) { Text("Find another").frame(maxWidth: .infinity) }.secondButton()
            }
        }
        .padding(16)
        .background(.fill.quaternary, in: SaveCard.shape)
    }

    private var smallMap: some View {
        let points = spots.map { MKMapPoint($0.coordinate) }
        let around = MKMapRect(around: points)
        // At least a few streets, and room for the pins, which stand above where they point.
        let street = 350 * MKMapPointsPerMeterAtLatitude(spots[0].coordinate.latitude)
        let shown = around.insetBy(dx: -max(around.width * 0.25, street), dy: -max(around.height * 0.35, street))
        return Map(initialPosition: .rect(shown), interactionModes: []) {
            ForEach(Array(spots.enumerated()), id: \.element.id) { i, spot in
                if spots.count == 1, let item = spot.item { Marker(item: item) } else { Marker("", monogram: Text(verbatim: "\(i + 1)"), coordinate: spot.coordinate) }
            }
        }
        .frame(height: 150)
        .clipShape(.rect(cornerRadius: 12, style: .continuous))
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

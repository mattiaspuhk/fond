import FondKit
import MapKit
import SwiftUI

/// Finding the right place on Apple's map, and then saying what to call it.
/// Apple's names and addresses are only ever shown next to its map and never kept. Its terms ask for both.
struct FindPlaceSheet: View {
    let place: Place
    let title: LocalizedStringKey
    let choose: (_ name: String, _ city: String, _ applePlaceID: String?) -> Void
    @State private var typed: String
    @State private var isTyping = false
    @State private var found: [OnMap] = []
    /// What was found last, or couldn't be. nil until the first answer.
    @State private var searched: String?
    @State private var failed: String?
    @State private var camera = MapCameraPosition.automatic
    @State private var tapped: OnMap.ID?
    @State private var path: [Choice] = []
    @Environment(\.dismiss) private var dismiss

    init(place: Place, title: LocalizedStringKey = "Find another", choose: @escaping (String, String, String?) -> Void) {
        (self.place, self.title, self.choose) = (place, title, choose)
        _typed = State(initialValue: place.searchWords)
    }

    var body: some View {
        NavigationStack(path: $path) {
            VStack(spacing: 0) {
                Map(position: $camera, selection: $tapped) {
                    ForEach(found) { Marker(item: $0.item).tag($0.id) }
                }
                .frame(height: isTyping ? 150 : 270)
                results
            }
            .animation(.smooth(duration: 0.25), value: isTyping)
            .searchable(text: $typed, isPresented: $isTyping, prompt: "Name and city")
            .autocorrectionDisabled() // names of places aren't in the dictionary
            .navigationTitle(title)
            .smallTitle()
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
            .navigationDestination(for: Choice.self) { choice in
                CheckPlace(place: place, item: choice.item, typed: typed) { name, city in
                    choose(name, city, choice.item?.identifier?.rawValue)
                    dismiss()
                }
            }
        }
        .task(id: typed) { await look() }
        .onChange(of: tapped) {
            guard let pin = found.first(where: { $0.id == tapped }) else { return }
            path = [Choice(item: pin.item)]
            tapped = nil
        }
    }

    private var results: some View {
        List {
            if let failed {
                Text(verbatim: failed).foregroundStyle(QuietText())
            } else if let searched, found.isEmpty {
                Text(verbatim: "Nothing for “\(searched)” on Apple Maps.").foregroundStyle(QuietText())
            }
            ForEach(found) { pin in
                NavigationLink(value: Choice(item: pin.item)) { NameAndAddress(item: pin.item) }
            }
            if searched != nil || failed != nil {
                NavigationLink(value: Choice(item: nil)) { Text("Not here? Type it yourself") }
            }
        }
        .listStyle(.plain)
        .scrollDismissesKeyboard(.immediately)
        .overlay { if searched == nil, failed == nil, !words.isEmpty { ProgressView() } }
    }

    private var words: String { typed.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Apple allows about 50 searches a minute, so this waits until someone stops typing for a moment.
    private func look() async {
        let words = words
        guard !words.isEmpty, words != searched else { return }
        if searched != nil || failed != nil { try? await Task.sleep(for: .seconds(0.4)) }
        guard !Task.isCancelled else { return }
        let request = MKLocalSearch.Request()
        request.naturalLanguageQuery = words
        request.resultTypes = [.pointOfInterest, .physicalFeature] // a lake or a viewpoint can be a place too
        do {
            show(try await MKLocalSearch(request: request).start().mapItems, for: words)
        } catch is CancellationError {
        } catch let error as MKError where error.code == .placemarkNotFound {
            show([], for: words)
        } catch {
            guard !Task.isCancelled else { return }
            (found, searched) = ([], nil)
            failed = (error as? MKError)?.code == .loadingThrottled ? "That was a lot of searches. Try again in a minute." : "Apple Maps can't be reached. Check your connection and try again."
        }
    }

    private func show(_ items: [MKMapItem], for words: String) {
        guard !Task.isCancelled else { return }
        found = items.enumerated().map { OnMap(id: "\(words) \($0.offset)", item: $0.element) }
        (searched, failed, camera) = (words, nil, .automatic)
        AccessibilityNotification.Announcement(items.isEmpty ? "Nothing found" : "\(items.count) found").post()
    }

    private struct OnMap: Identifiable { let id: String, item: MKMapItem }
    /// nil: it isn't on the map.
    private struct Choice: Hashable { let item: MKMapItem? }
}

/// The last look before it's kept: where it is, and what the card will say.
private struct CheckPlace: View {
    let item: MKMapItem?
    let keep: (_ name: String, _ city: String) -> Void
    @State private var name: String
    @State private var city: String

    init(place: Place, item: MKMapItem?, typed: String, keep: @escaping (String, String) -> Void) {
        (self.item, self.keep) = (item, keep)
        let words = place.suggestion(for: typed, in: item?.addressRepresentations?.cityName)
        (_name, _city) = (State(initialValue: words.name), State(initialValue: words.city))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let item {
                    Map(initialPosition: .item(item)) { Marker(item: item) }
                        .frame(height: 200)
                        .clipShape(SaveCard.shape)
                    NameAndAddress(item: item)
                }
                VStack(alignment: .leading, spacing: 8) {
                    RowGroup {
                        Field(title: "Name", hint: "What to call it", text: $name)
                        Field(title: "City", hint: "Leave empty if you're not sure", text: $city)
                    }
                    Text("Your card shows what you write here.").font(.subheadline).foregroundStyle(QuietText())
                }
                Button { keep(name, city) } label: { Text("This is it").frame(maxWidth: .infinity) }
                    .mainButton()
                    .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .padding(16)
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Is this the place?")
        .smallTitle()
    }
}

/// As Apple has it. Only for screens that show its map.
/// As Apple gives them. Only next to its map.
struct NameAndAddress: View {
    let item: MKMapItem

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: item.name ?? "No name").font(.headline)
            if let address = item.address?.shortAddress ?? item.address?.fullAddress { Text(verbatim: address).font(.subheadline).foregroundStyle(QuietText()) }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct Field: View {
    let title: LocalizedStringKey
    let hint: LocalizedStringKey
    @Binding var text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.subheadline).foregroundStyle(QuietText()).accessibilityHidden(true)
            TextField(title, text: $text, prompt: Text(hint).foregroundStyle(QuietText())).autocorrectionDisabled()
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }
}

/// Fond has the place right and only the city wrong.
struct CitySheet: View {
    @State var city: String
    let keep: (String) -> Void
    @FocusState private var isWriting: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                TextField("City", text: $city).focused($isWriting).autocorrectionDisabled().padding(20)
            }
            .navigationTitle("Which city is it in?")
            .smallTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") {
                        keep(city)
                        dismiss()
                    }
                    .disabled(city.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .onAppear { isWriting = true }
        .presentationDetents([.medium])
    }
}

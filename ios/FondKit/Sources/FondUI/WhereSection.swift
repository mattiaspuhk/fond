import FondKit
import MapKit
import SwiftUI

/// Where a save's places are, on a small map of Apple's, once the page has looked them up. For one place also its street, its phone number and what else Apple has on it.
struct WhereSection: View {
    let save: Save
    let findAnother: (Place) -> Void
    @State private var card: MKMapItem?
    @Environment(SavedMap.self) private var map
    @Environment(\.openURL) private var openURL

    var body: some View {
        let found = save.places.compactMap { place in map.spot(save, place).map { (place: place, spot: $0) } }
        if !found.isEmpty {
            VStack(spacing: 0) {
                if found.count == 1 {
                    Button { map.show(save, found[0].place) } label: { smallMap(found) }.accessibilityLabel("Show on map")
                } else {
                    smallMap(found)
                }
                if save.places.count == 1, let item = found[0].spot.item { about(item, of: found[0].place) }
            }
            .buttonStyle(.plain)
            .background(.fill.quaternary)
            .clipShape(SaveCard.shape)
            .mapItemDetailSheet(item: $card)
        }
    }

    private func smallMap(_ found: [(place: Place, spot: Spot)]) -> some View {
        SmallMap(spots: found.map(\.spot), height: 180) { i, spot in
            Marker(found[i].place.name, systemImage: save.category.symbol, coordinate: spot.coordinate).tint(save.category.style(.guessedEdge))
        }
    }

    @ViewBuilder private func about(_ item: MKMapItem, of place: Place) -> some View {
        Button { card = item } label: {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 4) {
                    NameAndAddress(item: item)
                    Text("Hours and more").font(.subheadline.weight(.semibold))
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(QuietText()).accessibilityHidden(true)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .contentShape(.rect)
        }
        .accessibilityHint("Opens Apple's card of this place")
        if let phone = item.phoneNumber, let call = URL(string: "tel:\(phone.filter { $0.isNumber || $0 == "+" })") {
            line
            Button { openURL(call) } label: { Row("Call", value: phone, symbol: "phone.fill") }
        }
        if let site = item.url, let host = site.host() {
            line
            Button { openURL(site) } label: { Row("Website", value: host.hasPrefix("www.") ? String(host.dropFirst(4)) : host, symbol: "arrow.up.right") }
        }
        // Only the name and the city say it's this one.
        if place.applePlaceId == nil, !place.isGuess {
            line
            Button { findAnother(place) } label: { Row("Not this one?", value: "Find another", symbol: "chevron.right") }
        }
    }

    private var line: some View { Divider().padding(.leading, 16) }
}

/// Apple's map as a picture, with these spots on it.
struct SmallMap<Pin: MapContent>: View {
    let spots: [Spot]
    var height: CGFloat = 150
    @MapContentBuilder let pin: (Int, Spot) -> Pin

    var body: some View {
        let around = MKMapRect(around: spots.map { MKMapPoint($0.coordinate) })
        // At least a few streets, and room for the pins, which stand above where they point.
        let street = 350 * MKMapPointsPerMeterAtLatitude(spots[0].coordinate.latitude)
        let shown = around.insetBy(dx: -max(around.width * 0.25, street), dy: -max(around.height * 0.35, street))
        Map(initialPosition: .rect(shown), interactionModes: []) {
            ForEach(Array(spots.enumerated()), id: \.element.id) { i, spot in pin(i, spot) }
        }
        // It only looks at where to be once.
        .id(spots.map(\.id))
        .frame(height: height)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

extension MKMapRect {
    init(around points: [MKMapPoint]) { self = points.reduce(.null) { $0.union(MKMapRect(origin: $1, size: .init())) } }
}

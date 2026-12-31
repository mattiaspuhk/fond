import Foundation

/// Tips of one kind, which share a row on the save page.
public struct TipGroup: Identifiable, Equatable {
    public let kind: TipKind
    public let label: String
    public let texts: [String]
    public var id: TipKind { kind }
}

extension Save {
    /// Why it's worth coming back to, for its card. Not when the card says that already.
    public var reason: String? { line.flatMap { line in state == .read && ![name, detail].contains { $0?.isSameWord(as: line) == true } ? line : nil } }

    /// What the post says that's good to know, by what it's about. What is about one of several places stands with that place.
    public var tipGroups: [TipGroup] {
        let rows = Set(places.count > 1 ? places.map(\.foundAs) : [])
        let left = tips.filter { !rows.contains($0.place ?? "") }
        return TipKind.allCases.compactMap { kind in
            // A place that has no row, such as one that Fond took for another, is named in front.
            let texts = left.filter { $0.kind == kind }.map { tip in places.count > 1 ? [tip.place, tip.text].compactMap(\.self).joined(separator: ": ") : tip.text }
            return texts.isEmpty ? nil : TipGroup(kind: kind, label: label(kind), texts: texts)
        }
    }

    /// About one of several places.
    public func tips(for place: Place) -> [Tip] { places.count > 1 ? tips.filter { $0.place == place.foundAs } : [] }

    /// "What to order" for a restaurant, and "The pieces" for an outfit.
    public func label(_ kind: TipKind) -> String {
        switch kind {
        case .why: "Why go"
        case .get:
            switch category {
            case .foodPlace: "What to order"
            case .travelSpot: "See and do"
            case .outfit: "The pieces"
            case .homeTech: "What you need"
            case .recipe, .other: "What's in it"
            }
        case .price: "Price"
        case .when: category == .foodPlace || category == .travelSpot || !places.isEmpty ? "When to go" : "Time"
        case .booking: "Booking"
        case .gettingThere: "Getting there"
        case .goodToKnow: "Tip"
        }
    }
}

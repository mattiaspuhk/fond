import FondKit
import SwiftUI

/// What the post says about ordering, prices, times and getting there, on a save page.
struct TipsSection: View {
    let save: Save

    var body: some View {
        let groups = save.tipGroups
        if !groups.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Heading("Good to know", size: 20, relativeTo: .title3)
                RowGroup { ForEach(groups) { TipRow(group: $0, symbol: $0.kind.symbol(in: save.category)) } }
                TipsNote(save: save)
            }
            .padding(.top, 10)
        }
    }
}

/// One note for all of them. A price or an opening time was true for whoever posted it.
struct TipsNote: View {
    let save: Save
    var body: some View { Text("This is what the \(save.kind) says, in Fond's words. Prices and times may have changed.").font(.subheadline).foregroundStyle(QuietText()) }
}

private struct TipRow: View {
    let group: TipGroup
    let symbol: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: symbol).font(.body.weight(.semibold)).dynamicTypeSize(...DynamicTypeSize.accessibility1).frame(width: 26).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                Text(group.label).font(.subheadline).foregroundStyle(QuietText())
                ForEach(Array(group.texts.enumerated()), id: \.offset) { _, text in Text(verbatim: text) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .accessibilityElement(children: .combine)
    }
}

/// The same for one of several places, inside its row.
struct PlaceTips: View {
    let save: Save
    let tips: [Tip]
    @ScaledMetric(relativeTo: .subheadline) private var symbolWidth: CGFloat = 18

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            ForEach(Array(tips.enumerated()), id: \.offset) { _, tip in
                if tip.kind == .why { Text(verbatim: tip.text) } else {
                    Label { Text(verbatim: tip.text) } icon: { Image(systemName: tip.kind.symbol(in: save.category)).imageScale(.small).foregroundStyle(QuietText()).frame(width: symbolWidth) }
                        .labelStyle(Inline())
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(Text(verbatim: "\(save.label(tip.kind)): \(tip.text)"))
                }
            }
        }
        .font(.subheadline)
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private struct Inline: LabelStyle {
        func makeBody(configuration: Configuration) -> some View { HStack(alignment: .firstTextBaseline, spacing: 5) { configuration.icon; configuration.title } }
    }
}

extension TipKind {
    func symbol(in category: FondKit.Category) -> String {
        switch self {
        case .why: "star.fill"
        case .get:
            switch category {
            case .foodPlace, .recipe: "fork.knife"
            case .travelSpot: "binoculars.fill"
            case .outfit: "tshirt.fill"
            case .homeTech: "cart.fill"
            case .other: "checklist"
            }
        case .price: "tag.fill"
        case .when: "clock.fill"
        case .booking: "calendar"
        case .gettingThere: "signpost.right.fill"
        case .goodToKnow: "lightbulb.fill"
        }
    }
}

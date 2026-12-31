import FondKit
import SwiftUI

/// A save on the board: its name, as large as fits, where it is, and why it was worth saving.
struct SaveCard: View {
    let save: Save
    let width: CGFloat
    @Environment(\.dynamicTypeSize) private var typeSize

    static let padding: CGFloat = 12
    static let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let picture = save.picture { SavePicture(url: picture, width: width, height: 130) }
            VStack(alignment: .leading, spacing: 13) {
                FittedName(fit: NameFitCache.fit(save.name, isGuess: save.isGuess, width: width - 2 * Self.padding, sizes: typeSize.isAccessibilitySize ? .wideCard : save.picture == nil ? .card : .cardWithPicture))
                // Words from strangers' posts, so never read as formatting or links.
                // At their own height, because the card's is rounded to whole pixels, and a hair too little would cut off the last line.
                if save.detail != nil || save.reason != nil {
                    VStack(alignment: .leading, spacing: 4) {
                        if let detail = save.detail { Text(verbatim: detail).fontWeight(.semibold).fixedSize(horizontal: false, vertical: true) }
                        if let reason = save.reason { Text(verbatim: reason).lineLimit(4).fixedSize(horizontal: false, vertical: true) }
                    }
                    .font(.subheadline)
                }
            }
            .padding(Self.padding)
        }
        .frame(width: width, alignment: .leading)
        .foregroundStyle(save.category.style(.text))
        .background(save.category.style(save.isGuess ? .guessedCard : .card), in: Self.shape)
        .clipShape(Self.shape)
        .contentShape(Self.shape) // a wide picture is cut off at the sides, and would still take the taps of the card next to it
        .overlay { if save.isGuess { Self.shape.strokeBorder(save.category.style(.guessedEdge), style: StrokeStyle(lineWidth: 2, dash: [5, 4])) } }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: [save.headline, save.detail, save.reason, save.category.name].compactMap(\.self).joined(separator: ", ")))
    }
}

/// Fitting measures a name dozens of times, and the same cards are drawn again on every scroll and refresh.
@MainActor enum NameFitCache {
    private struct Key: Hashable { let name: String, isGuess: Bool, width: CGFloat, sizes: NameFit.Sizes }
    private static var fits: [Key: NameFit] = [:]

    static func fit(_ name: String, isGuess: Bool, width: CGFloat, sizes: NameFit.Sizes) -> NameFit {
        let key = Key(name: name, isGuess: isGuess, width: width, sizes: sizes)
        if let fit = fits[key] { return fit }
        if fits.count > 1000 { fits = [:] }
        let fit = NameFit(name, isGuess: isGuess, width: width, sizes: sizes)
        fits[key] = fit
        return fit
    }
}

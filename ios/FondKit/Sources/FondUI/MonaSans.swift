import CoreText
import SwiftUI

/// The typeface of names and headings. Everything else uses the system font.
/// Letters it doesn't have, such as Japanese ones, come from the system font by themselves.
enum MonaSans {
    static let tracking = -0.015 // of the size

    static func font(size: CGFloat, weight: CGFloat, width: CGFloat) -> CTFont {
        let axes = [axis("wght"): weight, axis("wdth"): width] as CFDictionary
        let descriptor = CTFontDescriptorCreateCopyWithAttributes(base, [kCTFontVariationAttribute: axes] as CFDictionary)
        return CTFontCreateWithFontDescriptor(descriptor, size, nil)
    }

    /// How wide a line of text comes out.
    static func measure(_ text: String, size: CGFloat, weight: CGFloat, width: CGFloat) -> CGFloat {
        let attributes = [kCTFontAttributeName: font(size: size, weight: weight, width: width), kCTKernAttributeName: size * tracking] as CFDictionary
        let line = CTLineCreateWithAttributedString(CFAttributedStringCreate(nil, text as CFString, attributes))
        return CTLineGetTypographicBounds(line, nil, nil, nil)
    }

    // Core Text's font objects never change, so any thread may use them.
    private nonisolated(unsafe) static let base: CTFontDescriptor = {
        guard let url = Bundle.module.url(forResource: "MonaSans", withExtension: "ttf", subdirectory: "Fonts"),
              let found = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor], let first = found.first
        else { fatalError("MonaSans.ttf is missing from the app") }
        return first
    }()

    private static func axis(_ tag: String) -> NSNumber { NSNumber(value: tag.utf8.reduce(UInt32(0)) { $0 << 8 | UInt32($1) }) }
}

/// "Fond" and the section names.
struct Heading: View {
    let text: String
    @ScaledMetric private var size: CGFloat

    init(_ text: String, size: CGFloat, relativeTo style: Font.TextStyle) {
        self.text = text
        _size = ScaledMetric(wrappedValue: size, relativeTo: style)
    }

    var body: some View {
        Text(verbatim: text).font(Font(MonaSans.font(size: size, weight: 900, width: 115))).accessibilityAddTraits(.isHeader)
    }
}

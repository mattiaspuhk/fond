import FondKit
import SwiftUI

/// The colours of a category: bright cards in light mode, deep ones in dark mode.
/// Colour is never the only sign of a category, because some of these look alike to colour-blind people.
struct CategoryStyle: ShapeStyle {
    enum Part { case card, text, guessedCard, guessedEdge }
    let category: FondKit.Category
    let part: Part

    func resolve(in environment: EnvironmentValues) -> Color.Resolved {
        let isDark = environment.colorScheme == .dark
        let (card, text) = isDark ? category.darkColors : category.lightColors
        let color = switch part {
        case .card: Color(hex: card)
        case .text: Color(hex: text)
        case .guessedCard: (isDark ? Color.black : .white).mix(with: Color(hex: card), by: 0.24, in: .device)
        case .guessedEdge: Color(hex: card).mix(with: Color(hex: text), by: 0.25, in: .device)
        }
        return color.resolve(in: environment)
    }
}

extension FondKit.Category {
    func style(_ part: CategoryStyle.Part) -> CategoryStyle { CategoryStyle(category: self, part: part) }

    var symbol: String {
        switch self {
        case .foodPlace: "fork.knife"
        case .recipe: "frying.pan.fill"
        case .outfit: "tshirt.fill"
        case .travelSpot: "mountain.2.fill"
        case .homeTech: "lamp.desk.fill"
        case .other: "tray.fill"
        }
    }

    fileprivate var lightColors: (card: UInt32, text: UInt32) {
        switch self {
        case .foodPlace: (0xFF6A45, 0x2C0A02)
        case .recipe: (0xFFC93F, 0x2A1C00)
        case .outfit: (0xF7A6CD, 0x3A0922)
        case .travelSpot: (0x86B6FF, 0x04183B)
        case .homeTech: (0x79D19C, 0x04261A)
        case .other: (0xDCDCE0, 0x1C1C1E)
        }
    }

    fileprivate var darkColors: (card: UInt32, text: UInt32) {
        switch self {
        case .foodPlace: (0xA82B10, 0xFFE1D6)
        case .recipe: (0x865000, 0xFFECC2)
        case .outfit: (0x8A1F55, 0xFFDCEC)
        case .travelSpot: (0x17438F, 0xDBE8FF)
        case .homeTech: (0x0F5A3C, 0xD3F6E2)
        case .other: (0x4A4A50, 0xF0F0F3)
        }
    }
}

/// Grey text on a grey background. The system's `.secondary` is too faint there.
struct QuietText: ShapeStyle {
    func resolve(in environment: EnvironmentValues) -> Color.Resolved { Color(hex: environment.colorScheme == .dark ? 0xA3A3A9 : 0x5F5F64).resolve(in: environment) }
}

/// A sheet nothing shines through, in the system's own colours.
struct SolidSheet: ShapeStyle {
    func resolve(in environment: EnvironmentValues) -> Color.Resolved { Color(hex: environment.colorScheme == .dark ? 0x1C1C1E : 0xFFFFFF).resolve(in: environment) }
}

private extension Color {
    init(hex: UInt32) {
        self.init(red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

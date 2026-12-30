import Foundation

public typealias Recipe = Components.Schemas.Recipe
public typealias Ingredient = Components.Schemas.Ingredient

/// How a recipe reads. Nobody's guess is ever shown as the creator's.
extension Recipe {
    /// How many it serves and how long it takes, and who says so.
    public var facts: [(text: String, source: String)] {
        [servings.map { ($0.source.marked($0.text), $0.source.label) }, minutes.map { ($0.source.marked($0.text), $0.source.label) }].compactMap(\.self)
    }

    /// For a card: how long it takes, when somebody said so.
    var shortDetail: String? { minutes.flatMap { $0.source == .estimated ? nil : $0.text } }

    /// The ingredients under the name of what they're for, such as "dressing". No name when the post doesn't split them up.
    public var parts: [(name: String?, ingredients: [Ingredient])] {
        ingredients.reduce(into: []) { parts, ingredient in
            if let last = parts.last, last.name == ingredient.part { parts[parts.count - 1].ingredients.append(ingredient) } else { parts.append((ingredient.part, [ingredient])) }
        }
    }

    /// The creator's own page, when something came from it.
    public var website: URL? { websiteUrl.flatMap(URL.init).flatMap { $0.scheme == "https" && $0.host() != nil ? $0 : nil } }
}

extension Ingredient {
    /// "Probably" goes before the name when nobody named it.
    public var headline: String { source == .estimated ? source.marked(name) : name.prefix(1).uppercased() + name.dropFirst() }

    /// How much. "Probably" goes before an amount that is a guess, unless the name says it already.
    public var howMuch: String? { amount.map { source == .estimated ? $0.value : $0.source.marked($0.value) } }

    /// Who gave the amount, or who named it when nobody said how much. When nobody named the ingredient, how much of it is no better known.
    public var origin: String {
        guard let amount else { return source == .creator ? "Amount not given" : "\(source.label), amount not given" }
        return source == .estimated ? source.label : amount.source.label
    }

    /// "finely chopped, optional"
    public var more: String? {
        let parts = [preparation, optional ? "optional" : nil].compactMap(\.self)
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }

    /// For VoiceOver, which would spell out "tbsp".
    public var spoken: String {
        [[howMuch.map(Self.spelledOut), source.marked(name)].compactMap(\.self).joined(separator: " "), more, origin].compactMap(\.self).joined(separator: ", ")
    }

    private static func spelledOut(_ amount: String) -> String {
        let units = ["g": "grams", "kg": "kilograms", "ml": "millilitres", "l": "litres", "dl": "decilitres", "cl": "centilitres", "tbsp": "tablespoons", "tsp": "teaspoons", "oz": "ounces", "lb": "pounds"]
        let isOne = amount.wholeMatch(of: /(Probably )?1\s*[a-zA-Z]+/) != nil
        return amount.replacing(/(\d?)(\s*)([a-zA-Z]+)/) { match in
            guard let unit = units[match.3.lowercased()] else { return String(match.0) }
            return "\(match.1) \(isOne ? unit.dropLast() : unit[...])"
        }
    }
}

extension Components.Schemas.Detail {
    /// Who a step is from, when that isn't the creator.
    public var stepOrigin: String? { source == .creator ? nil : source.label }
}

private extension Components.Schemas.Servings {
    var text: String {
        let count = value.formatted() + (upTo.map { "–\($0.formatted())" } ?? "")
        return makes.map { "Makes \(count) \($0)" } ?? "Serves \(count)"
    }
}

private extension Components.Schemas.Minutes {
    var text: String {
        let (hours, minutes) = value.quotientAndRemainder(dividingBy: 60)
        return [hours == 0 ? nil : hours == 1 ? "1 hour" : "\(hours) hours", minutes == 0 ? nil : minutes == 1 ? "1 minute" : "\(minutes) minutes"].compactMap(\.self).joined(separator: " ")
    }
}

private extension Components.Schemas.Source {
    /// "Probably" in front of a guess.
    func marked(_ words: String) -> String { self == .estimated ? "Probably \(words.prefix(1).lowercased())\(words.dropFirst())" : words }
}

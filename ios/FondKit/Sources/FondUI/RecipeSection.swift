import FondKit
import SwiftUI

/// The recipe on a save page: servings and time, ingredients and steps, each with who it came from.
struct RecipeSection: View {
    let save: Save
    @Environment(\.openURL) private var openURL

    var body: some View {
        if let recipe = save.recipe, !(recipe.ingredients.isEmpty && recipe.steps.isEmpty) {
            if !recipe.facts.isEmpty {
                RowGroup {
                    ForEach(Array(recipe.facts.enumerated()), id: \.offset) { _, fact in Row(fact.text, value: fact.source).accessibilityElement(children: .combine) }
                }
            }
            if !recipe.ingredients.isEmpty { ingredients(recipe) }
            if !recipe.steps.isEmpty { steps(recipe) }
            if save.website == nil, let page = recipe.website {
                RowGroup {
                    Button { openURL(page) } label: { Row("Recipe page", value: page.host(), symbol: "arrow.up.right") }.accessibilityHint("Opens the website")
                }
            }
        } else if save.category == .recipe, save.state == .read, !save.tips.contains(where: { $0.kind == .get }) { // those say what's in it
            // A save someone moved here, or one from before Fond read recipes, wasn't searched for one.
            Text(verbatim: save.recipe == nil ? "Fond hasn't looked for a recipe in this \(save.kind)." : "Fond found no ingredients or steps in this \(save.kind).")
                .font(.subheadline).foregroundStyle(QuietText())
        }
    }

    private func ingredients(_ recipe: Recipe) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Heading("Ingredients", size: 20, relativeTo: .title3)
            ForEach(Array(recipe.parts.enumerated()), id: \.offset) { _, part in
                if let name = part.name { Text(verbatim: name.prefix(1).uppercased() + name.dropFirst()).font(.headline).accessibilityAddTraits(.isHeader).padding(.top, 4) }
                RowGroup {
                    ForEach(Array(part.ingredients.enumerated()), id: \.offset) { _, ingredient in IngredientRow(ingredient: ingredient) }
                }
            }
        }
        .padding(.top, 10)
    }

    private func steps(_ recipe: Recipe) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Heading("Steps", size: 20, relativeTo: .title3)
            RowGroup {
                ForEach(Array(recipe.steps.enumerated()), id: \.offset) { number, step in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(number + 1, format: .number).fontWeight(.semibold).monospacedDigit().foregroundStyle(QuietText())
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: step.value)
                            if let origin = step.stepOrigin { Text(origin).font(.subheadline).foregroundStyle(QuietText()) }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .accessibilityElement(children: .combine)
                }
            }
        }
        .padding(.top, 10)
    }
}

/// Left: what. Right: how much, and who said so. Below each other when the words are large.
private struct IngredientRow: View {
    let ingredient: Ingredient
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let isTall = typeSize.isAccessibilitySize
        let layout = isTall ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
        layout {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: ingredient.headline)
                if let more = ingredient.more { Text(verbatim: more).font(.subheadline).foregroundStyle(QuietText()) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            VStack(alignment: isTall ? .leading : .trailing, spacing: 2) {
                if let howMuch = ingredient.howMuch { Text(verbatim: howMuch).fontWeight(ingredient.amount?.source == .estimated ? .light : .semibold) } // a guess is thin
                Text(ingredient.origin).font(.subheadline).foregroundStyle(QuietText())
            }
            .multilineTextAlignment(isTall ? .leading : .trailing)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: ingredient.spoken))
    }
}

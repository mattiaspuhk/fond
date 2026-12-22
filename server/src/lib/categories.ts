export const CATEGORIES = ['food_place', 'recipe', 'outfit', 'travel_spot', 'home_tech', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];

/** How people see each category, in replies and later in the app. */
export const CATEGORY_LABELS: Record<Category, { emoji: string; name: string }> = {
  food_place: { emoji: '🍜', name: 'Food places' },
  recipe: { emoji: '🥘', name: 'Recipes' },
  outfit: { emoji: '👕', name: 'Outfits' },
  travel_spot: { emoji: '✈️', name: 'Travel spots' },
  home_tech: { emoji: '🏠', name: 'Home & tech' },
  other: { emoji: '📌', name: 'Other' },
};

/** The user's own choice if they made one, then the extraction's, then "other". */
export function effectiveCategory(own: string | null | undefined, extracted: string | null | undefined): Category {
  for (const c of [own, extracted]) if (c && (CATEGORIES as readonly string[]).includes(c)) return c as Category;
  return 'other';
}

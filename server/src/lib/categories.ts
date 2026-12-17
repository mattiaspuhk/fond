export const CATEGORIES = ['food_place', 'recipe', 'outfit', 'travel_spot', 'home_tech', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];

/** The user's own choice if they made one, then the extraction's, then "other". */
export function effectiveCategory(own: string | null | undefined, extracted: string | null | undefined): Category {
  for (const c of [own, extracted]) if (c && (CATEGORIES as readonly string[]).includes(c)) return c as Category;
  return 'other';
}

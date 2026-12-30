/** How much Fond knows of a post from someone who said it, and what is missing. The measure for what creators add. */
import type { Source } from '../pipeline/evidence.ts';
import type { PostData } from '../pipeline/postExtractor.ts';

export interface Details {
  /** How many of them somebody gave: the creator, or the page they linked to. Never Fond's own guesses. */
  given: number;
  of: number;
  /** The others, in words. */
  missing: string[];
}

/** Null for a post that Fond looks for no details in, such as an outfit. All zero when it looked and found nothing. */
export function detailsOf(data: PostData | null): Details | null {
  if (!data) return count([]);
  const { recipe, places } = data;
  if (recipe) {
    if (!recipe.ingredients.length) return count([]);
    const needed = recipe.ingredients.filter((i) => !i.optional);
    return count([['how many it serves', recipe.servings], ...needed.map((i) => [`how much ${i.name}`, i.amount] as const)]);
  }
  if (!places) return data.maybe ? count([]) : null;
  return count(places.flatMap((p) => [[`the name of ${p.name}`, p] as const, [`the city of ${p.name}`, p.city] as const]));
}

function count(all: (readonly [name: string, value: { source: Source } | null])[]): Details {
  const missing = all.filter(([, value]) => !value || value.source === 'estimated').map(([name]) => name);
  return { given: all.length - missing.length, of: all.length, missing };
}

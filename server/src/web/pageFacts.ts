/** All that Fond takes from a page. The rest of it goes no further than the process that reads it: see src/apart/apart.ts. */
import { headOf, placesIn, type PageHead, type PagePlace } from './pageData.ts';
import { recipeIn, type PageRecipe } from './recipeData.ts';

export interface PageFacts {
  head: PageHead;
  recipe: PageRecipe | null;
  places: PagePlace[];
}

export const factsIn = (html: string, url: string): PageFacts => ({ head: headOf(html, url), recipe: recipeIn(html), places: placesIn(html) });

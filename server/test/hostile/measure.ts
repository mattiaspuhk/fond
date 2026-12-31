/** Gives one hostile file to its readers, and prints what that took. In a process of its own, because it may never end, or use all the memory there is. */
import { readExport } from '../../src/imports/instagram.ts';
import { asText } from '../../src/pipeline/recipePage.ts';
import { headOf, placesIn } from '../../src/web/pageData.ts';
import { recipeIn } from '../../src/web/recipeData.ts';
import { isAllowed } from '../../src/web/robots.ts';
import * as files from './files.ts';

const [kind, name] = process.argv.slice(2) as ['robots' | 'pages' | 'exported', string];
const file = files[kind][name]!();
const readers: Record<typeof kind, Record<string, () => unknown>> = {
  robots: { isAllowed: () => isAllowed(file, `/${'a'.repeat(5000)}`) },
  pages: { headOf: () => headOf(file, 'https://example.com/'), recipeIn: () => { const recipe = recipeIn(file); return recipe && { ...recipe, forClaude: asText(recipe) }; }, placesIn: () => placesIn(file).slice(0, 20) },
  exported: { readExport: () => readExport(file) },
};
for (const [reader, run] of Object.entries(readers[kind])) {
  const before = process.cpuUsage();
  const letters = JSON.stringify(run()).length;
  const { user, system } = process.cpuUsage(before);
  console.log(JSON.stringify({ reader, seconds: (user + system) / 1e6, letters }));
}

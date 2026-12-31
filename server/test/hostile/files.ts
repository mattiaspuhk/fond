/** Files made to cost as much as they can within the sizes Fond takes. Each is made only when asked for. */
import { gzipSync } from 'node:zlib';

const PAGE = 2 * 1024 * 1024;
const ROBOTS = 500 * 1024;
const EXPORT = 20 * 1024 * 1024;

/** As often as it fits. */
const fill = (bytes: number, piece: string | ((i: number) => string), start = '', end = ''): string => {
  const pieces: string[] = [];
  for (let [i, left] = [0, bytes - start.length - end.length]; ; i++) {
    const next = typeof piece === 'string' ? piece : piece(i);
    if ((left -= next.length) < 0) break;
    pieces.push(next);
  }
  return start + pieces.join('') + end;
};
const json = (text: string) => `<script type="application/ld+json">${text}</script>`;
const graph = (piece: string | ((i: number) => string), end = '') => json(fill(PAGE - 100, (i) => (i ? ',' : '') + (typeof piece === 'string' ? piece : piece(i)), '{"@graph":[', `${end}]}`));
const [some, many] = [(n: number, piece: (i: number) => string) => Array.from({ length: n }, (_, i) => piece(i)).join(','), 'x'.repeat(480)];

export const robots: Record<string, () => string> = {
  'many names for many rules': () => fill(ROBOTS / 2, (i) => `User-agent: a${i}\n`) + 'User-agent: *\n' + fill(ROBOTS / 2 - 20, (i) => `Disallow: /${i}\n`),
  'our name again and again': () => fill(ROBOTS / 2, 'User-agent: *\n') + fill(ROBOTS / 2, 'Disallow: /a\n'),
  'rules that nearly fit': () => fill(ROBOTS, 'Disallow: /*aaab\n', 'User-agent: *\n'),
  'one rule of stars': () => fill(ROBOTS, '*a', 'User-agent: *\nDisallow: /', 'b'),
  'one line of spaces': () => fill(ROBOTS, ' ', 'User-agent', 'x'),
  'one long name': () => fill(ROBOTS, 'a-'),
};

export const pages: Record<string, () => string> = {
  'titles that never close': () => fill(PAGE, '<title >'),
  'titles without a space': () => fill(PAGE, '<title>'),
  'scripts closed inside their tag': () => fill(PAGE, '<script </script', '', '>'),
  'scripts that never close': () => fill(PAGE, '<script'),
  'empty scripts': () => fill(PAGE, json('')),
  'only <': () => fill(PAGE, '<'),
  'tags that never close': () => fill(PAGE, '<meta '),
  'long tags full of names': () => fill(PAGE, `<meta ${'a'.repeat(4900)}>`),
  'long tags full of quotes': () => fill(PAGE, `<meta ${'a="'.repeat(1600)}>`),
  'as many properties as fit': () => fill(PAGE, (i) => `<meta name=a${i} content=b>`),
  'a title of codes': () => fill(PAGE, '&amp;', '<title>'),
  'comments that never close': () => fill(PAGE, '<!--'),
  'links as long as they go': () => fill(PAGE, `<link rel=canonical href="https://example.com/?${'utm_a&'.repeat(780)}">`),
  'authors that point at one large object': () => json(`{"@graph":[{"@id":"a","name":"A",${some(20_000, (i) => `"f${i}":1`)}},{"@type":"Recipe","name":"FAKE","recipeIngredient":["1 egg"],"author":[${some(100_000, () => '{"@id":"a"}')}]}]}`),
  'authors that point at one with many names': () => json(`{"@graph":[{"@id":"a","name":[${some(100_000, () => '"abcd"')}]},{"@type":"Recipe","name":"FAKE","recipeIngredient":["1 egg"],"author":[${some(90_000, () => '{"@id":"a"}')}]}]}`),
  'recipes that share a large author': () => graph((i) => (i ? '{"@type":"Recipe","name":"FAKE","ingredients":"1 egg","author":{"@id":"a"}}' : `{"@id":"a","name":[${some(100_000, () => '"abcd"')}]}`)),
  'recipes without anything in them': () => graph('{"@type":"Recipe"}'),
  'objects in objects': () => json('{"a":'.repeat(330_000) + '1' + '}'.repeat(330_000)),
  'lists in lists': () => json('['.repeat(1_000_000) + ']'.repeat(1_000_000)),
  'a kind made of lists in lists': () => json(`{"@type":${'['.repeat(3000)}${']'.repeat(3000)}}`),
  'a kind that is no text': () => json('{"@type":{"toString":1,"valueOf":1}}'),
  'as many objects as fit': () => json(fill(PAGE - 100, (i) => (i ? ',{}' : '{}'), '[', ']')),
  'lists at every depth': () => graph(`[[[[[[{}]]]]]]`),
  'ingredients made of tags': () => json(`{"@type":"Recipe","name":"FAKE","recipeIngredient":[${some(200_000, () => '"<b>a"')}]}`),
  'one ingredient as long as the page': () => json(`{"@type":"Recipe","name":"FAKE","recipeIngredient":"${'&amp;'.repeat(400_000)}"}`),
  'one step of many lines': () => json(`{"@type":"Recipe","name":"FAKE","recipeIngredient":"1 egg","recipeInstructions":"${'<br>'.repeat(500_000)}"}`),
  'steps in groups': () => json(`{"@type":"Recipe","name":"FAKE","recipeIngredient":"1 egg","recipeInstructions":[${some(40_000, () => '{"itemListElement":[{"itemListElement":"a<br>b"}]}')}]}`),
  'places that are nearly the same': () => graph((i) => `{"@type":"Hotel","name":"a","address":"${many} ${i}"}`),
  'many small places': () => graph((i) => `{"@type":"Hotel","name":"a","address":"a ${i}"}`),
  'one place, again and again': () => graph('{"@type":"Hotel","name":"a","address":"a 1"}'),
};

/** Under the size only while packed. */
export const bomb = (): Buffer => gzipSync(Buffer.alloc(300 * 1024 * 1024));

const post = (i: number) => `https://www.instagram.com/p/FAKE${i}/`;
export const exported: Record<string, () => string> = {
  'as many posts as fit': () => fill(EXPORT, (i) => `${i ? ',' : ''}{"string_map_data":{"a":{"href":"${post(i)}","timestamp":1690000000}}}`, '{"saved_saved_media":[', ']}'),
  'as many empty posts as fit': () => fill(EXPORT, (i) => (i ? ',{}' : '{}'), '[', ']'),
  'one post with many links': () => fill(EXPORT, (i) => `${i ? ',' : ''}{"value":"http://instagram.com/p/"}`, '[{"timestamp":1690000000,"label_values":[', ']}]'),
  'posts with links that lead nowhere': () => fill(EXPORT, (i) => `${i ? ',' : ''}{"timestamp":1690000000,"label_values":[${some(300, () => '{"value":"http://instagram.com/p/"}')}]}`, '[', ']'),
  'one link with many parts': () => fill(EXPORT, 'utm_a&', '{"saved_saved_media":[{"string_map_data":{"a":{"href":"https://www.instagram.com/p/FAKE/?', '","timestamp":1690000000}}}]}'),
  'groups in one post': () => fill(EXPORT, (i) => `${i ? ',' : ''}{"dict":[{"dict":[{"value":"http://instagram.com/x"}]}]}`, '[{"timestamp":1690000000,"label_values":[', ']}]'),
  'lists in lists': () => '['.repeat(EXPORT / 2) + ']'.repeat(EXPORT / 2),
};

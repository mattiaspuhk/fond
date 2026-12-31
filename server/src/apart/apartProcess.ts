/** The process behind apart.ts: a file comes in, and what was read in it goes out as JSON. It gets no secrets and asks for nothing. */
import { text } from 'node:stream/consumers';
import { readExport } from '../imports/instagram.ts';
import { factsIn } from '../web/pageFacts.ts';

const file = await text(process.stdin);
if (process.argv[2] === 'export') process.stdout.write(JSON.stringify(readExport(file)));
else {
  const start = file.indexOf('\n'); // the first line is the page's address
  process.stdout.write(JSON.stringify(factsIn(file.slice(start + 1), file.slice(0, start))));
}

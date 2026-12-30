/**
 * pnpm token:create --user <user id> --name "Claude Code"
 *
 * Makes a token that lets an AI agent read this person's saves at /mcp, and shows it once. Without --user it takes
 * the only person there is. The app's Settings do the same. To take a token back, use the app.
 */
import { parseArgs } from 'node:util';
import { eq } from 'drizzle-orm';
import { createApiToken } from '../src/accounts/apiTokens.ts';
import { connect } from '../src/db/client.ts';
import { users } from '../src/db/schema.ts';
import { env } from '../src/lib/config.ts';

const { values } = parseArgs({ options: { user: { type: 'string' }, name: { type: 'string', default: 'My agent' } } });
if (values.user && !/^[0-9a-f-]{36}$/i.test(values.user)) throw new Error('--user takes a Fond user ID, such as 0199b0c4-…');

const { db, close } = connect(env.required('DATABASE_URL'));
try {
  const people = await db.select({ id: users.id }).from(users).where(values.user ? eq(users.id, values.user) : undefined).limit(2);
  if (people.length !== 1) throw new Error(people.length ? 'There are several people. Say whose saves with --user <user id>.' : 'No such person in this database.');
  const { token } = await createApiToken(db, people[0]!.id, values.name);
  const server = (env.optional('PUBLIC_BASE_URL') ?? `http://localhost:${env.optional('PORT') ?? 3000}`).replace(/\/+$/, '');
  console.log(`This is shown once. Anyone who has it can read these saves:\n\n${token}\n\nTo connect Claude Code:\n\nclaude mcp add --transport http --scope user fond ${server}/mcp --header "Authorization: Bearer ${token}"`);
} finally {
  await close();
}

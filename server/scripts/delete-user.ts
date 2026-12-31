/**
 * pnpm delete:user <Instagram sender ID, or Fond user ID>          shows what there is about them
 * pnpm delete:user <Instagram sender ID, or Fond user ID> --yes    deletes it, for good
 *
 * For someone who asks in a way other than the app, which can do this itself. Works on the database in DATABASE_URL.
 */
import { parseArgs } from 'node:util';
import { arrayContains, count, eq } from 'drizzle-orm';
import { appleDisconnect } from '../src/accounts/apple.ts';
import { deletePerson } from '../src/accounts/deletePerson.ts';
import { connect } from '../src/db/client.ts';
import { apiTokens, inboundMessages, saves, users, webhookEvents } from '../src/db/schema.ts';
import { loadIphoneAppConfig, required } from '../src/lib/config.ts';

const { values, positionals: [id, ...more] } = parseArgs({ allowPositionals: true, options: { yes: { type: 'boolean', default: false } } });
if (!id || more.length) throw new Error('Say who: pnpm delete:user <Instagram sender ID, or Fond user ID>');
const byUserId = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

const { db, close } = connect(required('DATABASE_URL'));
try {
  const [user] = await db.select().from(users).where(byUserId ? eq(users.id, id) : eq(users.igSenderId, id));
  const senderId = byUserId ? user?.igSenderId : id;
  const deliveries = senderId ? await db.$count(webhookEvents, arrayContains(webhookEvents.senderIds, [senderId])) : 0;
  if (!user && !deliveries) {
    console.log('There is nothing about them in this database.');
  } else {
    const of = async (table: typeof saves | typeof inboundMessages | typeof apiTokens) =>
      user ? (await db.select({ n: count() }).from(table).where(eq(table.userId, user.id)))[0]!.n : 0;
    console.table({ account: user ? 1 : 0, saves: await of(saves), 'records of messages': await of(inboundMessages), 'agent tokens': await of(apiTokens), 'deliveries from Instagram': deliveries });
    if (!values.yes) {
      console.log('Nothing was deleted. To delete all of it for good, run this again with --yes.');
    } else {
      const app = loadIphoneAppConfig();
      const { leftAtApple } = await deletePerson(db, user ? { userId: user.id } : { senderId: id }, app && { disconnect: appleDisconnect(app), encryptionKey: app.encryptionKey });
      console.log('Deleted.');
      if (leftAtApple) console.log('Fond could not be removed from their Apple Account. Ask them to do it: Settings > their name > Sign in with Apple > Fond > Delete.');
    }
  }
} finally {
  await close();
}

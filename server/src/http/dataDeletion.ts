/** Where Meta asks us to delete someone who removed Fond in their settings, and the page it then sends them to. */
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { deletePerson, type AppleAccess } from '../accounts/deletePerson.ts';
import type { Db } from '../db/client.ts';
import { deletions } from '../db/schema.ts';
import { readSignedRequest } from '../meta/signedRequest.ts';
import { contactLink, page } from './pages.ts';

export interface DataDeletionDeps {
  db: Db;
  /** Any of these may have signed it, as with the webhook. */
  secrets: string[];
  /** Null when nobody can sign in with Apple yet. */
  apple: AppleAccess | null;
  /** The server's public address. Without it, the one Meta asked at. */
  publicUrl?: string | undefined;
  contactEmail?: string | undefined;
}

export function dataDeletionRoutes({ db, secrets, apple, publicUrl, contactEmail }: DataDeletionDeps) {
  const app = new Hono();

  app.post('/webhooks/meta/data-deletion', async (c) => {
    const { signed_request } = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const asked = typeof signed_request === 'string' ? readSignedRequest(signed_request, secrets) : null;
    if (!asked) return c.json({ error: 'bad_request' }, 400);
    const { code } = await deletePerson(db, { senderId: asked.userId }, apple);
    return c.json({ url: `${publicUrl ?? new URL(c.req.url).origin}/data-deletion/${code}`, confirmation_code: code });
  });

  app.get('/data-deletion/:code', async (c) => {
    c.header('cache-control', 'no-store');
    c.header('referrer-policy', 'no-referrer'); // the address holds the code
    const code = c.req.param('code');
    const [deletion] = /^[\w-]+$/.test(code) ? await db.select().from(deletions).where(eq(deletions.code, code)) : [];
    if (!deletion) return c.html(page('Not found', '<h1>There is no deletion with this code</h1>\n<p>Check that the whole address was copied.</p>'), 404);
    const day = deletion.deletedAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    return c.html(deletion.found
      ? page('Deleted', `<h1>Your Fond data is deleted</h1>
<p>This was done on ${day}: your account, saves, notes and messages, and the posts that only you had saved.</p>
<p>If you save to a collection you share with Fond after that, a new account starts. To stop that, remove Fond from the collection on Instagram.</p>`)
      : page('Nothing found', `<h1>We found nothing to delete</h1>
<p>On ${day}, Instagram asked us to delete the data of one of its users. We looked for the number it gave us, and nobody in Fond has it.</p>
<p>Instagram may give apps another number for the same person when they send a message. If you did use Fond, delete your account in the app, under Settings, or write to ${contactLink(contactEmail)}.</p>`));
  });
  return app;
}

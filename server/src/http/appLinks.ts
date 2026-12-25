/** Links that open the app. On an iPhone with Fond installed, iOS handles them and never asks for the page. */
import { Hono } from 'hono';
import { page } from './pages.ts';

const NO_APP = page('Open this link in Fond', `<h1>Open this link in the Fond app</h1>
<p>It connects your Instagram saves to the app, so it only works on an iPhone with Fond installed. Fond is in a private test for now.</p>
<p>The link works for 15 minutes. For a new one, send "connect" to Fond on Instagram.</p>`);

export function appLinkRoutes({ teamId, bundleId }: { teamId: string; bundleId: string }) {
  const app = new Hono();
  app.get('/.well-known/apple-app-site-association', (c) => c.json({
    applinks: { details: [{ appIDs: [`${teamId}.${bundleId}`], components: [{ '/': '/l/*' }] }] },
  }));
  app.get('/l/:code', (c) => {
    c.header('referrer-policy', 'no-referrer'); // the address holds the code
    return c.html(NO_APP);
  });
  return app;
}

import { Hono } from 'hono';

/**
 * Meta asks for a privacy policy URL and a data deletion URL before an app can go Live.
 * This is a short, honest placeholder for the capture test. Review it before using it,
 * and replace it with a proper policy before anyone outside the team uses Fond.
 */
const privacy = (contact: string) => page('Fond privacy', `<h1>Fond privacy notice</h1>
<p>Fond is in a private test. Only people on the Fond team send it messages.</p>
<p><strong>What we receive:</strong> when you send a message to the Fond Instagram account, Instagram passes us that message, including any post you shared and your Instagram-scoped ID. When you share a post to Fond from your phone, we receive what your phone's share sheet sends.</p>
<p><strong>What we do with it:</strong> we store it to find out what Instagram and TikTok send to apps like ours. We don't sell it, share it or use it for advertising.</p>
<p><strong>Deleting your data:</strong> email ${contact} and we will delete every message from you within 30 days.</p>`);

export function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;color:#222;background:#fff}</style></head><body>
${body}
</body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

export function pageRoutes(contactEmail?: string) {
  const app = new Hono();
  const contact = contactEmail ? `<a href="mailto:${escapeHtml(contactEmail)}">${escapeHtml(contactEmail)}</a>` : 'the Fond team';
  app.get('/privacy', (c) => c.html(privacy(contact)));
  return app;
}

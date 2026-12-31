import { Hono } from 'hono';
import { privacy, terms } from './legal.ts';

export function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;color:#222;background:#fff}h2{margin-top:2rem;font-size:1.2rem}dt{font-weight:600}dd{margin:0 0 1rem}</style></head><body>
${body}
</body></html>`;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

/** Where people can write to, as HTML. */
export const contactLink = (email: string | undefined): string => (email ? `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>` : 'the Fond team');

/** Apple and Meta both ask for these addresses. */
export function pageRoutes(contactEmail?: string, withCreators = false) {
  const app = new Hono();
  app.get('/privacy', (c) => c.html(page('Fond privacy', privacy(contactLink(contactEmail), withCreators))));
  app.get('/terms', (c) => c.html(page('Fond terms', terms(contactLink(contactEmail)))));
  return app;
}

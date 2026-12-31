/** The page where someone lets an AI agent read their saves, or doesn't. Plain HTML, no scripts, nothing from elsewhere. */
import { createHash } from 'node:crypto';
import { isOnTheirComputer, type AgentClient } from '../oauth/clients.ts';
import { escapeHtml } from './pages.ts';

/** me: whoever signed in with Apple. The other two are the people in the local prototype. */
export interface Person { who: 'me' | 'yours' | 'demo'; userId: string; username: string | null; saves: number }

// Colours, corners and buttons as in the app. Letters are the system's: Mona Sans would be bigger than the whole page.
const STYLE = `:root{color-scheme:light dark;--page:#fff;--text:#000;--quiet:#5c5c61;--card:#f1f1f3;--second:#e4e4e8;--button:#000;--on-button:#fff}
@media(prefers-color-scheme:dark){:root{--page:#000;--text:#fff;--quiet:#a5a5ab;--card:#1c1c1e;--second:#2c2c2e;--button:#fff;--on-button:#000}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--text);font:1.0625rem/1.45 -apple-system,system-ui,sans-serif;-webkit-text-size-adjust:100%}
main{max-width:30rem;margin:0 auto;padding:1.5rem 1rem 2.5rem}
.fond{margin:0 0 2rem;font-weight:850;font-size:1.25rem}
h1{margin:0 0 .5rem;font-size:clamp(1.75rem,8vw,2.25rem);line-height:1.1;font-weight:850;letter-spacing:-.02em;overflow-wrap:anywhere}
h2{margin:0 0 .5rem;padding:0;font-size:1.0625rem;font-weight:600}
p{margin:0 0 1rem;overflow-wrap:anywhere}
.quiet{color:var(--quiet);font-size:.9375rem}
.card{margin:0 0 .5rem;padding:1rem;border-radius:18px;background:var(--card)}
.card p:last-child,.card ul:last-child{margin-bottom:0}
ul{margin:0 0 1rem;padding-left:1.25rem}
label{display:flex;align-items:center;gap:.75rem;min-height:2.75rem}
input{width:1.375rem;height:1.375rem;margin:0;flex:none;accent-color:var(--button)}
.buttons{display:grid;gap:.5rem;margin:1.5rem 0}
button{width:100%;min-height:3.25rem;padding:.75rem 1rem;border:0;border-radius:18px;font:inherit;font-weight:600;background:var(--second);color:var(--text);cursor:pointer}
button.main{background:var(--button);color:var(--on-button)}
button.link{min-height:2.75rem;padding:0;text-align:left;background:none;font-weight:400;text-decoration:underline}
:focus-visible{outline:3px solid #2f7bff;outline-offset:2px}`;

/** The shell of a page in this look, and the headers to send with it. more is CSS that only some pages need. */
export function pagesInStyle(more = '') {
  const style = STYLE + more;
  return {
    /**
     * Nobody may show these pages inside their own, where they could lay something over "Allow". Forms are left out of the
     * policy on purpose: browsers hold it against the redirect after "Allow", which has to leave this site.
     *
     * Agents on the web open the consent page in a pop-up, and many wait for a message from that pop-up once it's back at their own
     * address. Any other opener policy here cuts the two apart for good. All that an opener can do to this page is send the
     * window elsewhere or close it: it can't read or press anything.
     */
    headers: {
      'content-security-policy': `default-src 'none'; style-src 'sha256-${createHash('sha256').update(style).digest('base64')}'; base-uri 'none'; frame-ancestors 'none'`,
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'cross-origin-opener-policy': 'unsafe-none',
      // Not "no-referrer": the form would then come without saying where it's from.
      'referrer-policy': 'same-origin',
    },
    /** body and head are HTML. */
    shell: (title: string, body: string, head = ''): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${head}<title>${escapeHtml(title)}</title>
<style>${style}</style></head><body><main>
<p class="fond">Fond</p>
${body}
</main></body></html>`,
  };
}

const { headers, shell } = pagesInStyle();
export const PAGE_HEADERS = headers;

export const messagePage = (title: string, text: string): string => shell(title, `<h1>${escapeHtml(title)}</h1>\n<p>${escapeHtml(text)}</p>`);

export interface Consent {
  client: AgentClient;
  redirectUri: string;
  people: Person[];
  /** Whether someone who isn't here yet can sign in with Apple. */
  withApple: boolean;
  isLocal: boolean;
}

export function consentPage({ client, redirectUri, people, withApple, isLocal }: Consent): string {
  // The site is certain: its document came from there. The name is only what that document says.
  const site = new URL(client.id).hostname;
  const title = `Let ${site} read your saves?`;
  return shell(title, `<h1>${escapeHtml(title)}</h1>
<p>It calls itself “${escapeHtml(client.name)}”. Fond can't check that name, only the site it comes from.</p>
<form method="post">
<div class="card"><h2>It can read</h2>
<ul><li>everything you saved, and what Fond found in it</li><li>your own notes, and where you've been</li></ul>
<h2>It can't</h2>
<ul><li>change or delete anything</li></ul></div>
<div class="card"><p>${goesTo(site, redirectUri)}</p></div>
${people.length ? whose(people, isLocal) : ''}
<div class="buttons">${buttons(people, withApple, isLocal)}
<button name="answer" value="deny">Don't allow</button></div>
</form>
<p class="quiet">It can come back for more without asking, until you disconnect it: in the Fond app, under Settings, “Connect your agent”. What it reads goes to whoever runs it.</p>`);
}

function goesTo(site: string, redirectUri: string): string {
  if (isOnTheirComputer(redirectUri)) return `The answer goes to a program on this computer (${escapeHtml(new URL(redirectUri).hostname)}). Any program can ask in the name of ${escapeHtml(site)}, so only allow this if you've just started it yourself.`;
  const to = new URL(redirectUri).hostname;
  return to === site ? `The answer goes to ${escapeHtml(to)}. Only allow this if you've just started it yourself.` : `The answer goes to another site: <strong>${escapeHtml(to)}</strong>. Only allow this if you know it, and have just started this yourself.`;
}

const count = (saves: number): string => (saves === 1 ? '1 save' : `${saves} saves`);

function whose(people: Person[], isLocal: boolean): string {
  if (!isLocal) {
    const [me] = people;
    return `<div class="card"><h2>You're signed in</h2>
<p>${me!.username ? `As @${escapeHtml(me!.username)} on Instagram, with ${count(me!.saves)}.` : `With ${count(me!.saves)}.`}</p>
<input type="hidden" name="who" value="me"><button class="link" name="answer" value="apple">Use another Apple Account</button></div>`;
  }
  const names = { yours: 'Your saves', demo: 'Demo saves', me: 'Your saves' };
  return `<div class="card" role="radiogroup" aria-labelledby="which"><h2 id="which">Which saves, on this Mac?</h2>
${people.map(({ who, saves }, i) => `<label><input type="radio" name="who" value="${who}"${i === 0 ? ' checked' : ''}>${names[who]} (${saves})</label>`).join('\n')}</div>`;
}

function buttons(people: Person[], withApple: boolean, isLocal: boolean): string {
  if (people.length) return '<button class="main" name="answer" value="allow">Allow</button>';
  if (withApple) return '<button class="main" name="answer" value="apple">Sign in with Apple</button>';
  return `<p>${isLocal ? 'There are no saves on this Mac yet. Wait until <code>pnpm prototype</code> says that Fond is running, and load this page again. If you deleted the account, stop it and start it again first.'
    : "Signing in isn't available here yet, so nothing can be allowed. You can give an agent a token instead: in the Fond app, under Settings, “Connect your agent”."}</p>`;
}

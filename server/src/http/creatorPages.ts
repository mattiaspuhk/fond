/** The HTML of the pages for creators. No scripts, nothing from elsewhere. Everything from a post is escaped. */
import type { Creator } from '../creators/accounts.ts';
import { savedByWords, WHAT_CREATORS_SEE } from '../creators/counts.ts';
import type { Details } from '../creators/details.ts';
import type { CreatorPost } from '../creators/posts.ts';
import type { Category } from '../lib/categories.ts';
import { shorten } from '../pipeline/post.ts';
import { pagesInStyle } from './consentPage.ts';
import { escapeHtml } from './pages.ts';

// What these pages have on top of the page that lets an agent in.
const { headers, shell } = pagesInStyle(`
.food_place{--c:#ff6a45;--k:#2c0a02}.recipe{--c:#ffc93f;--k:#2a1c00}.outfit{--c:#f7a6cd;--k:#3a0922}.travel_spot{--c:#86b6ff;--k:#04183b}.home_tech{--c:#79d19c;--k:#04261a}.other{--c:#dcdce0;--k:#1c1c1e}
@media(prefers-color-scheme:dark){.food_place{--c:#a82b10;--k:#ffe1d6}.recipe{--c:#865000;--k:#ffecc2}.outfit{--c:#8a1f55;--k:#ffdcec}.travel_spot{--c:#17438f;--k:#dbe8ff}.home_tech{--c:#0f5a3c;--k:#d3f6e2}.other{--c:#4a4a50;--k:#f0f0f3}}
.posts{list-style:none;margin:1.5rem 0;padding:0}
.post{margin:0 0 .5rem;padding:.75rem;border-radius:18px;background:var(--c);color:var(--k)}
.post h2{margin:0 0 .75rem;font-size:clamp(1.5rem,7vw,2rem);line-height:1.02;font-weight:850;letter-spacing:-.015em;overflow-wrap:anywhere}
.post p{margin:0 0 .25rem;font-size:.9375rem}
.post a{display:inline-block;padding:.75rem 0 .25rem;color:inherit;font-weight:600}
form{margin:0}
button,.button{display:block;margin:0 0 .5rem}
.button{padding:.875rem 1rem;border-radius:18px;font-weight:600;text-align:center;text-decoration:none;background:var(--second)}
.button.main{background:var(--button);color:var(--on-button)}
details{margin:0 0 .5rem;padding:1rem;border-radius:18px;background:var(--card)}
summary{min-height:1.5rem;font-weight:600;cursor:pointer}
details p{margin-top:.75rem}
.card button,details button{margin:0}
a{color:inherit}`);
// Nobody has to open these in a pop-up, so no other window gets hold of them.
export const PAGE_HEADERS = { ...headers, 'cross-origin-opener-policy': 'same-origin' };

/** Why they are back on the first page. */
export type Notice = 'too-many' | 'expired' | 'declined' | 'failed' | 'no-account' | 'several' | 'disconnected';
const NOTICES: Record<Notice, string> = {
  'too-many': 'Too many tries at once. Nothing was connected. Wait a minute, then try again.',
  expired: "That sign-in had run out or didn't start in this browser. Nothing was connected. Try again from here.",
  declined: 'You said no, so nothing was connected or shared.',
  failed: "Instagram didn't answer the way it should. Nothing was connected. Try again in a few minutes.",
  'no-account': 'There was no professional account to connect. Instagram only allows this for Business and Creator accounts. You can switch yours in Instagram, under Settings.',
  several: 'You picked more than one account. Try again and pick one.',
  disconnected: 'You are disconnected. Fond deleted its access, your captions and your comments, and took back what your posts had gained from them.',
};

export const connectPage = (notice: Notice | undefined, isStandIn: boolean): string => shell('Fond for creators', `${notice ? `<div class="card" role="status"><p>${NOTICES[notice]}</p></div>\n` : ''}<h1>People save your posts. See how often.</h1>
<p>People keep posts in Fond to cook, visit or buy something later. Fond works out the recipe or the place. It often misses what you only wrote in the comments.</p>
<p>Connect your Instagram, and Fond gets it from you instead of guessing. You see about how many people saved each post.</p>
<form method="post" action="/creators/connect"><button class="main">Connect with Instagram</button></form>
${isStandIn ? '<p class="quiet">This is a trial on one Mac. The button leads to made-up creators, not to Instagram.</p>' : ''}
<div class="card"><h2>What Fond reads</h2>
<ul><li>your name on Instagram</li><li>the captions and addresses of your posts</li><li>your own comments under them</li></ul>
<p>It keeps this only for posts that someone saved in Fond. An AI, Claude by Anthropic, reads them.</p></div>
<div class="card"><h2>What you see</h2>
<p>${WHAT_CREATORS_SEE}</p></div>
<div class="card"><h2>What Fond never does</h2>
<ul><li>post, comment or send messages for you</li><li>keep what others wrote under your posts</li><li>read your messages, even if Instagram asks you about them</li><li>tell you who saved a post</li></ul></div>
<div class="card"><h2>What people who saved your post get</h2>
<p>The recipe or the place, as far as Fond knows it, and a link to your post. Their own AI agent also gets your name.</p></div>
<p class="quiet">You can disconnect at any time, and Fond then deletes all of it. More in the <a href="/privacy">privacy notice</a>.</p>`);

export function postsPage(creator: Creator, posts: CreatorPost[]): string {
  const ended = creator.tokenExpiresAt !== null && creator.tokenExpiresAt <= new Date();
  const isLooking = !ended && creator.lastSyncedAt === null;
  // Comes back by itself while there is something to wait for today.
  const refresh = isLooking || (!ended && posts.some((p) => p.waiting && !p.pausedUntil)) ? '<meta http-equiv="refresh" content="5">' : '';
  return shell('Your posts in Fond', `<h1>Your posts in Fond</h1>
<p>Connected as @${escapeHtml(creator.username)}.</p>
${ended ? `<div class="card" role="status"><p>Instagram has ended Fond's access, so nothing new is read. If you don't connect again within 30 days, Fond deletes everything it has from you.</p>
<form method="post" action="/creators/connect"><button class="main">Connect again</button></form></div>` : ''}
${isLooking ? '<div class="card" role="status"><p>Fond is looking for your posts among those people saved.</p></div>' : ''}
${posts.length ? `<ul class="posts">\n${posts.map(card).join('\n')}\n</ul>
<p class="quiet">Details are the amounts in a recipe and how many it serves, or the name and city of a place. To add one, write it in a comment under your post. Fond looks once a day.</p>`
    : isLooking ? '' : '<p>There is no post here yet.</p>'}
<p class="quiet">${WHAT_CREATORS_SEE}</p>
<a class="button" href="/creators/export">Download what Fond has from you</a>
<form method="post" action="/creators/sign-out"><button>Sign out of this browser</button></form>
<details><summary>Disconnect</summary>
<p>Fond deletes its access to your Instagram, your captions and your comments. It also takes back what your posts gained, so they go back to what Fond had found without you. This can't be undone, but you can connect again.</p>
<form method="post" action="/creators/disconnect"><button class="main">Disconnect and delete</button></form></details>`, refresh);
}

function card(post: CreatorPost): string {
  const name = post.title ?? (post.caption ? shorten(post.caption.split('\n')[0]!, 60) : 'A post without words');
  const lines = [`Saved by ${savedByWords(post.savedBy)} people`, ...progress(post)];
  return `<li class="post ${post.category satisfies Category}"><h2>${escapeHtml(name)}</h2>
${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('\n')}
<a href="${escapeHtml(post.url)}" rel="noopener noreferrer">Open on Instagram</a></li>`;
}

function progress({ now, before, waiting, pausedUntil }: CreatorPost): string[] {
  if (waiting) return [pausedUntil ? 'Fond has read as much as it may for today. It reads your words tomorrow.' : 'Fond is reading what you wrote.'];
  if (now === undefined) return ["Fond hasn't read it yet."];
  if (now === null) return ['Fond only looks for details in recipes and places so far.'];
  const missing = now.missing.length > 5 ? [...now.missing.slice(0, 5), `${now.missing.length - 5} more`] : now.missing;
  return [
    !now.of ? 'Fond found no recipe or place in it.' : missing.length ? `${known(now)}. Missing, or only a guess: ${missing.join(', ')}.` : `All ${now.of} details known`,
    ...(before && known(before) !== known(now) ? [`Before you connected: ${before.of ? known(before) : 'nothing'}`] : []),
  ];
}
const known = ({ given, of }: Details): string => `${given} of ${of} details known`;

/** In place of Meta's page, for the stand-in. The links are ours. */
export const standInPage = (creators: { username: string; about: string; link: string }[], no: string): string => shell('Not Instagram', `<h1>This is not Instagram</h1>
<p>On the real thing, Instagram would ask here whether Fond may read your posts and comments. These creators are made up, and so are their posts.</p>
${creators.map(({ username, about, link }) => `<a class="button main" href="${escapeHtml(link)}">Allow as @${escapeHtml(username)} (${escapeHtml(about.toLowerCase())})</a>`).join('\n')}
<a class="button" href="${escapeHtml(no)}">Don't allow</a>`);

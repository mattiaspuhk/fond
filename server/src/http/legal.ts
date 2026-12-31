/**
 * The privacy notice and the terms: drafts, for a lawyer to go over before strangers use Fond. They say what the code
 * does, so change them along with it. Nothing in them may be a promise that no code keeps.
 */
import { FORGET_DAYS, SESSION_DAYS } from '../creators/accounts.ts';
import { WHAT_CREATORS_SEE } from '../creators/counts.ts';
import { KEEP_MESSAGES_DAYS, KEEP_SENDER_HASH_DAYS } from '../jobs/cleanUp.ts';
import { REFRESH_DAYS } from '../oauth/connections.ts';

const CHANGED = '31 December 2026';

/** contact is HTML. */
export const privacy = (contact: string, withCreators = false): string => `<h1>Fond privacy notice</h1>
<p>Last changed ${CHANGED}. Fond is in a private test.</p>
<p>You save Instagram posts to a collection you share with Fond. In the app you can also add links to web pages, and bring in your old saves from a file you get from Instagram. Fond works out what's in the posts and pages, such as the name and city of a restaurant or the ingredients of a recipe, and keeps that for you in the app. This page says what we keep, for how long, and who else sees it. We don't sell your data or use it for advertising, and neither the app nor our pages have trackers. ${withCreators ? COOKIES_WITH_CREATORS : 'The only cookies are on the page where you let an AI agent in. They keep you signed in there while you decide, and are gone after ten minutes.'}</p>

<h2>What we keep, and for how long</h2>
<dl>
<dt>The number Instagram gives us for you, and your Instagram name</dt>
<dd>The number says whose saves are whose. We ask Instagram for your name when you want to connect the app, so that the app can show whose account it is. Kept until you delete your account.</dd>
<dt>The messages Instagram passes on to us</dt>
<dd>What you save to the shared collection, and anything you write to Fond, including the words around a link. Fond looks for posts in them. We empty them about ${KEEP_MESSAGES_DAYS} days after they arrive.</dd>
<dt>A record of each message</dt>
<dd>Its number, its kind, such as a save or "stop", when it was sent, and whether Fond answered it. Not what it said. Kept until you delete your account.</dd>
<dt>Your saves</dt>
<dd>What you saved and when, your notes, and what you moved, marked or put right. Kept until you delete your account. A single save that you delete disappears from the app and from your agents at once, but stays on our server, marked as deleted, until you delete your account.</dd>
<dt>The old saves you bring in</dt>
<dd>From Instagram's file, Fond takes the link to each post, when you saved it and the name of the account that posted it. Those become saves like the others. We don't keep the file, and don't take anything else from it, such as captions. We don't open the links. Until all of them are saved, we keep a list of those that are left. After that we keep when you brought them in and how many there were, until you delete your account.</dd>
<dt>The posts and pages you saved</dt>
<dd>The caption, the links and what Fond found: what kind of post it is, a title, a short description, the places in it, what it says is good to know, such as what to order, what it costs and when to go, and its recipe, with short quotes that show where a place or an amount came from. The description, what's good to know and the steps of a recipe are in our own words. If something came from a web page, its address too. Of a page you saved: its title, its address on the web and that of its picture, and what Fond found in it, including the street address of a restaurant. We don't keep the page itself or a copy of the picture. Everyone who saved the same post or page shares this, but nobody sees who else did. Kept for as long as one person has a record of saving it.</dd>
<dt>Your sign-in with Apple</dt>
<dd>If you use the app: the number Apple gives us for you, and an encrypted key that lets us disconnect Fond from your Apple Account later. We don't ask Apple for your name or email. Kept until you delete your account. We also keep a scrambled key for each phone you're signed in on, until you sign out.</dd>
<dt>The AI agents you connect</dt>
<dd>If you gave it a token: what you called it, when you added it, when it last came, and a scrambled form of its token. Kept until you delete your account.</dd>
<dd>If you let it in by signing in: the name it gives itself, the web addresses it comes from and sends you back to, when you let it in, when it last came, and scrambled forms of its keys. Kept until you disconnect it or delete your account, or until it hasn't come for about ${REFRESH_DAYS} days.</dd>
<dt>What reading posts and pages costs us</dt>
<dd>The amount for each step, and whose save it was for, because there is a daily limit for each person. When you delete your account, the amounts stay without any link to you.</dd>
</dl>

<h2>AI reads the posts and pages</h2>
<p>We send posts and pages to Anthropic, an American company whose AI model Claude works out what they're about. Of a post, it gets the caption and, if we know it, the name of the account that posted it. Of a web page you save, it gets the title, the short description that the page gives of itself, and its recipe if it has one. It doesn't get your name, your number, your notes or your messages.</p>
<p>For people who agreed to it, for now only the Fond team, Fond also reads the video of a post. Our own server downloads it, takes still pictures from it and writes down what is said. The pictures, the words shown on screen and the words spoken go to Anthropic. The sound doesn't. The video, the pictures and the sound are deleted from our server straight after, and we don't keep what was said or shown, apart from short quotes that name a place or give an amount in a recipe, and what Fond wrote down from it in its own words.</p>

<h2>Fond opens web pages</h2>
<p>When you add a link to a web page, our server opens that page to read it. When a caption leaves amounts out and links to a web page, our server may open that page too, to look for the recipe, and send that recipe to Anthropic along with the post. The website sees the address of our server, that it's Fond's bot, and which page it opened. We don't tell it who you are or who saved the page or the post. Fond asks the site first whether bots may read the page, and never opens pages on Instagram, Facebook, Threads or TikTok.</p>
<p>The picture on a web page you saved comes straight from that website to your iPhone when the app shows it. So the website, or whoever keeps its pictures, sees your internet address and which picture it was, as when you open the page yourself. We don't add anything that says who you are.</p>

${withCreators ? CREATORS : ''}<h2>Who else sees it</h2>
<ul>
<li><strong>Railway</strong>, an American company, runs our server and database, so everything on this page is stored there.</li>
<li><strong>Meta</strong> runs Instagram. Your messages to Fond, and Fond's to you, go through it.</li>
<li><strong>Apple</strong> handles signing in, in the app and on the page where you let an AI agent in. When you look for a place in the app, your iPhone sends what you type to Apple Maps. When you open the Map tab, or a save with a place in it, it sends the names, addresses, neighbourhoods and cities of those places, to show them on a map.</li>
<li><strong>Google</strong> gets the name, address or neighbourhood, and city of a place when you open it in Google Maps. That only happens if you chose Google Maps in Settings.</li>
<li><strong>Sentry</strong>, an American company, may get a report when something breaks. It can hold the number of a message or a post, never what a message or a post says.</li>
<li><strong>Your own AI agent</strong>, if you connect one in the app's Settings. It can read all your saves and notes, and can't change anything. What it does with them is up to you and whoever makes it. You can take its access away at any time. When an agent asks to be let in, our server may open a page of its maker's that says who it is. That website sees the address of our server, not who you are.</li>
</ul>

<h2>Messages from Fond</h2>
<p>Fond is a bot. It may write to you on Instagram to say what it found in a post. Send it "stop" and it confirms that, and then doesn't write again unless you send "start". It still keeps what you save.</p>

<h2>Take your data with you</h2>
<p>In the app, under Settings, "Export my data" makes a file with your saves, notes, imports, connected agents and choice of maps app.</p>

<h2>Delete everything</h2>
<p>In the app, under Settings, "Delete my account" deletes everything about you at once: your account, saves, notes, imports, messages, agents and sign-ins, and the posts and pages that only you had saved. It also disconnects Fond from your Apple Account. Posts and pages that others saved too stay, without any sign of you.</p>
<p>For about ${KEEP_SENDER_HASH_DAYS} days we keep a scrambled form of your Instagram number, so that a message that was still on its way isn't saved. After that, only the date of the deletion is left. Error reports and server logs from before can still hold the number of a message, but not what it said or who sent it.</p>
<p>If you save to the shared collection again later, Fond starts a new account for you. To stop that, remove Fond from the collection on Instagram.</p>
<p>If you don't have the app, or have a question, write to ${contact}.</p>`;

// Both are only on the page while FOND_CREATORS is on.
const COOKIES_WITH_CREATORS = `Only two parts of our site have cookies. Where you let an AI agent in, they keep you signed in while you decide, and are gone after ten minutes. On the pages for creators, one lasts ten minutes while you connect your Instagram, and one keeps you signed in for ${SESSION_DAYS} days.`;
const CREATORS = `<h2>If you're a creator and connect your Instagram</h2>
<p>Creators can connect their own Instagram account to Fond, so that Fond gets a recipe or a place from them and doesn't have to guess.</p>
<ul>
<li><strong>What we get from Instagram:</strong> the number and name of your account, an encrypted key that lets Fond read it, and your posts with your captions. For posts that someone saved in Fond, also the comments under them.</li>
<li><strong>What we keep:</strong> the number, the name and the key. For posts that someone saved: the address, the caption, when you posted it and your own comments. We don't keep your other posts, or what others wrote under yours.</li>
<li><strong>Who gets it:</strong> Anthropic, as with every post, gets the caption, your comments and your name. People who saved the post see what Fond found in it and a link to it, and their own AI agents also get your name.</li>
<li><strong>What you see:</strong> what Fond found in your posts, and about how many people saved each one. ${WHAT_CREATORS_SEE}</li>
<li><strong>Until when:</strong> until you disconnect, on the page for creators or in Meta's settings. We then delete all of this, and what Fond found with it. If your key stops working and you don't connect again, we do the same after ${FORGET_DAYS} days.</li>
</ul>
<p><strong>If you save posts:</strong> a creator who connected can see about how many people saved their post, never who. If they showed a post to nobody but you, though, they can guess.</p>

`;

export const terms = (contact: string): string => `<h1>Fond terms</h1>
<p>Last changed ${CHANGED}. Fond is in a private test, and free.</p>

<h2>What Fond does</h2>
<p>You save Instagram posts to a collection you share with Fond, or add links to web pages in the app. Fond reads them with AI and files them for you. You can also bring in your old Instagram saves, which it lists without reading them. How it handles your data is in the <a href="/privacy">privacy notice</a>.</p>

<h2>Fond can be wrong</h2>
<p>What Fond worked out by itself is marked "probably". It can also misread what a post or a page says. Check anything that matters, such as an address, opening hours, or an ingredient you're allergic to, before you rely on it. The same goes for what an AI agent makes of your saves.</p>

<h2>What we ask of you</h2>
<ul>
<li>Only connect an Instagram account that is yours, and only bring in a file with your own saves.</li>
<li>Keep the tokens for your AI agents to yourself. Whoever has one can read your saves and notes. If one gets out, remove that agent in Settings.</li>
<li>Only let in an AI agent you know. When one asks, Fond shows which website it comes from. The name is only what it calls itself.</li>
<li>Don't use Fond for anything illegal, and don't try to break it, overload it or get at someone else's saves.</li>
</ul>

<h2>The posts and pages aren't ours or yours</h2>
<p>A post or a web page belongs to whoever made it. Fond keeps what it found in it and, when Instagram gives us one, a link to it, so that you can go back to it. Saving one in Fond doesn't give you the right to publish it.</p>

<h2>Limits</h2>
<p>Fond reads a limited number of posts and pages a day. Over that, your saves are kept, and read the next day or later.</p>

<h2>Changes, and stopping</h2>
<p>This is a test: things can change, break or stop, and saves can get lost. You can export yours in Settings. You can also delete your account there at any time. We may close an account that breaks these terms.</p>
<p>Nothing here takes away rights that the law gives you.</p>
<p>Questions: write to ${contact}.</p>`;

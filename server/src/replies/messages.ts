/**
 * Everything Fond says apart from the answer to a save. Saving to the shared collection is the one way we tell
 * people about, although posts sent as a message are saved too.
 */

/** Sent once, before the first answer. Some places require by law that a bot says it is one. */
export const WELCOME = `Hi, I'm Fond, a bot. Save a reel to the collection you share with me, and I'll look for the place or recipe in it.
Reply "stop" at any time and I won't message you again.`;

export const HELP = `I'm a bot, so I can't chat. Save a post to the collection you share with me, and I'll file it and look for the place or recipe in it.
Reply "stop" if you don't want messages from me.`;

/** Added to the help once there is an app. */
export const HELP_CONNECT = `Send "connect" to see your saves in the Fond app.`;

/** The link comes last, so nothing after it can end up in it. */
export const connectWith = (link: string, minutes: number) => `Open this on your iPhone to see your saves in the Fond app. It works for ${minutes} minutes. Don't send it to anyone else.
${link}`;

export const CONNECTED = `You're already connected. Your saves are in the Fond app.`;

/** Also for a post we couldn't identify, so it doesn't say what went wrong. */
export const UNSUPPORTED = `I couldn't save that. I can only keep Instagram posts and reels, so try saving it to the collection you share with me.`;

export const OPTED_OUT = `OK, I won't message you again. I'll still keep what you save. Reply "start" to hear from me again.`;

export const OPTED_IN = `Messages are on. I'll tell you what I find in the posts you save.`;

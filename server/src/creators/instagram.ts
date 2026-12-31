/** What Fond asks Instagram about a creator who connected. meta.ts really asks, standIn.ts makes the answers up. */
export interface Instagram {
  /** Where the creator says yes or no. Meta then sends them back to redirectUri, with the state. */
  signInUrl(to: { redirectUri: string; state: string }): string;
  /** Trades the code they come back with for a token. A code works once. */
  signIn(code: string, redirectUri: string): Promise<SignedIn>;
  /** A token that lasts longer than this one, which must still work. */
  renew(token: string): Promise<Token>;
  /** The professional accounts they let Fond read. */
  accounts(token: string): Promise<Account[]>;
  /** Their posts, newest first, a page at a time. */
  media(token: string, accountId: string): AsyncIterable<Media[]>;
  /** What the creator wrote under one of their own posts, replies too, newest first. Nobody else's comments. */
  ownComments(token: string, mediaId: string, account: Account): Promise<string[]>;
}

export interface Token {
  token: string;
  /** Null when it doesn't run out. */
  expiresAt: Date | null;
}
export interface SignedIn extends Token {
  /** Who Meta says gave the permission. */
  metaUserId: string | null;
  accounts: Account[];
}
export interface Account { id: string; username: string }
export interface Media { id: string; caption: string | null; url: string; postedAt: Date }

/** The token no longer works: it ran out, or the creator took it back. Only they can put that right. */
export class TokenRefused extends Error {}

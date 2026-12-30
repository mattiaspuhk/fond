/**
 * Made-up creators for Fond on one Mac, in place of Instagram, so that connecting can be tried without Meta. Two of
 * them, with posts that match some of the demo saves of pnpm prototype. Only loadCreatorsConfig() turns this on.
 */
import { readFileSync } from 'node:fs';
import { TokenRefused, type Instagram } from './instagram.ts';

interface StandInPost { id: string; url: string; daysAgo: number; caption: string; comments?: { by: string; text: string }[] }
interface StandInCreator { id: string; username: string; about: string; posts: StandInPost[] }

/** Where they are picked, in place of Meta's page. */
export const STAND_IN_PATH = '/creators/stand-in';

let read: StandInCreator[] | undefined;
export const standInCreators = (): StandInCreator[] =>
  (read ??= (JSON.parse(readFileSync(new URL('../../fixtures/fake/creators.json', import.meta.url), 'utf8')) as { creators: StandInCreator[] }).creators);

const DAY = 86_400_000;
const TOKEN = 'FAKE_TOKEN_';
const CODE = 'FAKE_CODE_';

export function standInInstagram(): Instagram {
  const inSixtyDays = () => new Date(Date.now() + 60 * DAY);
  const creatorOf = (secret: string, prefix: string): StandInCreator => {
    const found = standInCreators().find((c) => secret === prefix + c.id);
    if (!found) throw new TokenRefused('Not one of the made-up creators');
    return found;
  };
  return {
    signInUrl: ({ state }) => `${STAND_IN_PATH}?${new URLSearchParams({ state })}`,
    async signIn(code) {
      const { id, username } = creatorOf(code, CODE);
      return { token: TOKEN + id, expiresAt: inSixtyDays(), metaUserId: null, accounts: [{ id, username }] };
    },
    async renew(token) {
      creatorOf(token, TOKEN);
      return { token, expiresAt: inSixtyDays() };
    },
    async accounts(token) {
      const { id, username } = creatorOf(token, TOKEN);
      return [{ id, username }];
    },
    async *media(token) {
      yield creatorOf(token, TOKEN).posts.map(({ id, url, caption, daysAgo }) => ({ id, url, caption, postedAt: new Date(Date.now() - daysAgo * DAY) }));
    },
    async ownComments(token, mediaId, { username }) {
      return creatorOf(token, TOKEN).posts.find((p) => p.id === mediaId)?.comments?.filter((c) => c.by === username).map((c) => c.text) ?? [];
    },
  };
}

export const standInCode = ({ id }: { id: string }): string => CODE + id;

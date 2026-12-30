/**
 * How many people saved a creator's post, as the creator may know it. Nothing on their page moves with what someone does
 * today: a creator who has just sent a post to one person would see at once that this person uses Fond and saved it.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { creatorPosts, saves } from '../db/schema.ts';

/** Never the number itself, because a creator with accounts of their own could subtract those. */
const STEPS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000];
/** Listed, and below the first step. */
const FEW = 1;

/** On the page and in the privacy notice, in the same words. */
export const WHAT_CREATORS_SEE = `Fond counts once a day, and only what was saved before midnight (UTC). A post is on your page from the day after somebody first saved it. Below ${STEPS[0]} people it only says “fewer than ${STEPS[0]}”. Above that it says steps: ${STEPS.slice(0, 5).join(', ')} or more, and so on. Fond never says who saved it.`;

export const savedByWords = (step: number): string => (step === FEW ? `fewer than ${STEPS[0]}` : `${step.toLocaleString('en')} or more`);

/**
 * Sets the step these posts have reached, or takes them off the page. Run it once a day, and for a post that has just
 * been matched. Deleting and linking accounts, and saving again, only show the next day because the page reads the step.
 * The prototype counts up to now, because all of its made-up saves came in when it was first started.
 */
export async function countSaves(db: Db, which: SQL, { upToNow = false } = {}): Promise<void> {
  const until = upToNow ? new Date() : new Date(new Date().setUTCHours(0, 0, 0, 0));
  // When Fond got a save is in its ID, a UUIDv7. saved_at can be years old when it came from someone's Instagram file.
  const time = until.getTime().toString(16).padStart(12, '0');
  const firstId = `${time.slice(0, 8)}-${time.slice(8)}-0000-0000-000000000000`;
  // One post can be here twice, saved in two ways that nothing has joined yet.
  const people = sql`(select count(distinct s.user_id) from ${creatorPosts} same join ${saves} s on s.post_id = same.post_id
    where same.creator_account_id = ${creatorPosts.creatorAccountId} and same.media_id = ${creatorPosts.mediaId}
    and s.id < ${firstId}::uuid and s.saved_at < ${until.toISOString()} and (s.deleted_at is null or s.deleted_at >= ${until.toISOString()}))`;
  const steps = sql.raw(`array[${[FEW, ...STEPS].join(', ')}]`);
  await db.update(creatorPosts).set({ savedBy: sql`(select max(step) from unnest(${steps}) step where step <= ${people})` }).where(which);
}

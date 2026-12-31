/** The demo saves of pnpm prototype, as Instagram would deliver them. They go through the real webhook and worker. */
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { users, webhookEvents } from '../db/schema.ts';
import { DEMO_SENDER } from '../http/localPrototype.ts';
import { newId } from '../lib/ids.ts';

interface DemoSave {
  id: string;
  daysAgo: number;
  caption?: string;
  /** Adds the address of the post. It's made up, so it leads to Instagram's "not available" page. */
  link?: boolean;
  /** A save from a shared collection: nothing but a video, which nobody may read here. */
  collection?: boolean;
}

export const demoSaves = (JSON.parse(readFileSync(new URL('../../fixtures/fake/demo-saves.json', import.meta.url), 'utf8')) as { saves: DemoSave[] }).saves;

const midOf = ({ id }: DemoSave): string => `FAKE_DEMO_${id}`;

export function demoDelivery(save: DemoSave, now = Date.now()): object {
  const { id, daysAgo, caption, link, collection } = save;
  const at = Math.round(now - daysAgo * 86_400_000);
  const attachment = collection
    ? { type: 'unsupported_type', payload: { url: 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=10000000000000001&signature=FAKESIGNATURE' } }
    : { type: 'ig_reel', payload: { ...(link && { url: `https://www.instagram.com/reel/FAKE-${id}/` }), title: caption, reel_video_id: `FAKE_DEMO_${id}` } };
  return { object: 'instagram', entry: [{ id: 'FAKE_FOND_ACCOUNT', time: at, messaging: [{ sender: { id: DEMO_SENDER }, recipient: { id: 'FAKE_FOND_ACCOUNT' }, timestamp: at, message: { mid: midOf(save), attachments: [attachment] } }] }] };
}

/**
 * Those that were never delivered. Asking by message ID and not by save means that one the user deleted stays deleted,
 * and that a first run which was cut short goes on where it stopped.
 */
export async function missingDemoSaves(db: Db): Promise<DemoSave[]> {
  const mid = sql<string | null>`${webhookEvents.payload} #>> '{entry,0,messaging,0,message,mid}'`;
  const have = new Set((await db.select({ mid }).from(webhookEvents).where(eq(webhookEvents.signatureValid, true))).map((row) => row.mid));
  return demoSaves.filter((save) => !have.has(midOf(save)));
}

/** The person they belong to, with a name for Settings. Instagram only tells us names when Fond answers someone. */
export async function addDemoPerson(db: Db): Promise<void> {
  await db.insert(users).values({ id: newId(), igSenderId: DEMO_SENDER, igUsername: 'demo.saves' }).onConflictDoNothing({ target: users.igSenderId });
}

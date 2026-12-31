import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationsFolder } from '../src/db/client.ts';
import { webhookEvents } from '../src/db/schema.ts';
import { peopleIn, withoutMessages } from '../src/instagram/people.ts';
import { newId } from '../src/lib/ids.ts';
import { testApp } from './helpers.ts';

const message = (from: string, to: string, timestamp = 1000) => ({ sender: { id: from }, recipient: { id: to }, timestamp, message: { mid: `FAKE_${from}_${timestamp}` } });
const delivery = (...messaging: unknown[]) => ({ object: 'instagram', entry: [{ id: 'FAKE_FOND', time: 1, messaging }] });

describe('who is in a delivery', () => {
  it('is everyone who wrote or was written to, once, and never Fond itself', () => {
    expect(peopleIn(delivery(message('FAKE_A', 'FAKE_FOND'), message('FAKE_A', 'FAKE_FOND'), message('FAKE_FOND', 'FAKE_B')))).toEqual(['FAKE_A', 'FAKE_B']);
  });
  it.each([null, undefined, 'x', [], {}, { entry: 'x' }, { entry: [null, { messaging: {} }, { messaging: [null, 'x', { sender: null }] }] }, { _unparseable_body: true }])('is nobody in %j', (payload) => {
    expect(peopleIn(payload)).toEqual([]);
    expect(withoutMessages(payload, () => true)).toBe(payload);
  });
});

describe('taking messages out', () => {
  const both = delivery(message('FAKE_A', 'FAKE_FOND'), message('FAKE_FOND', 'FAKE_A'), message('FAKE_B', 'FAKE_FOND'));
  it('leaves the others as they were', () => {
    expect(withoutMessages(both, (person) => person === 'FAKE_A')).toEqual(delivery(message('FAKE_B', 'FAKE_FOND')));
  });
  it('gives back null when nothing is left, and the same thing when nothing was taken out', () => {
    expect(withoutMessages(both, () => true)).toBeNull();
    expect(withoutMessages(both, () => false)).toBe(both);
  });
  it('can go by when they were sent', () => {
    const late = delivery(message('FAKE_A', 'FAKE_FOND', 1000), message('FAKE_A', 'FAKE_FOND', 3000));
    expect(withoutMessages(late, (_person, at) => at! <= 2000)).toEqual(delivery(message('FAKE_A', 'FAKE_FOND', 3000)));
  });
});

it('the migration finds the same people in the deliveries that were there before', async () => {
  const t = await testApp();
  const payloads = [
    delivery(message('FAKE_A', 'FAKE_FOND'), message('FAKE_FOND', 'FAKE_B'), message('FAKE_A', 'FAKE_FOND')),
    { ...delivery(), entry: [...delivery(message('FAKE_C', 'FAKE_FOND')).entry, { id: 'FAKE_OTHER', messaging: [message('FAKE_D', 'FAKE_OTHER')] }] },
    delivery({ sender: { id: 123 } }), delivery({ sender: null }, null as never), { entry: 'x' }, { entry: [null] }, {}, [], 'x',
  ];
  await t.db.insert(webhookEvents).values(payloads.map((payload) => ({ id: newId(), signatureValid: true, payload, headers: {}, rawBody: '' })));
  const files = readdirSync(migrationsFolder).filter((name) => name.endsWith('.sql')).map((name) => readFileSync(join(migrationsFolder, name), 'utf8'));
  await t.client.exec(files.find((sql) => sql.includes('SET "sender_ids"'))!.split('--> statement-breakpoint').at(-1)!);
  for (const { payload, senderIds } of await t.db.select().from(webhookEvents)) expect([...senderIds].sort()).toEqual(peopleIn(payload).sort());
  expect(await t.db.$count(webhookEvents)).toBe(payloads.length);
  await t.close();
});

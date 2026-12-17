import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describe, expect, it } from 'vitest';
import * as Sentry from '@sentry/node';
import { describeError, reportError, sentryOptions } from '../src/lib/errors.ts';

describe('describeError', () => {
  it("leaves a failed query's values out, because they can be captions and sender IDs", () => {
    const err = new DrizzleQueryError('insert into posts values ($1)', ['FAKE private caption'], new Error('duplicate key'));
    expect(err.message).toContain('FAKE private caption'); // what we're protecting against
    expect(describeError(err)).toBe('Database query failed: duplicate key');
    expect(describeError({ ...err, message: err.message, stack: err.stack })).toBe('Database query failed: duplicate key'); // as pg-boss passes it on
  });

  it('says something useful about errors that are not plain Errors', () => {
    expect(describeError({ message: 'connection lost', stack: 'x', queue: 'extract-post' })).toBe('connection lost');
    expect(describeError(new AggregateError([Object.assign(new Error(''), { code: 'ECONNREFUSED' })]))).toBe('ECONNREFUSED');
    expect(describeError('just text')).toBe('just text');
  });
});

describe('what Sentry receives', () => {
  it('holds no caption, even when a line of it looks like a line of code', async () => {
    const sent: string[] = [];
    Sentry.init({ ...sentryOptions('worker', 'test'), dsn: 'https://fake@localhost/1', transport: () => ({ send: async (e) => { sent.push(JSON.stringify(e)); return {}; }, flush: async () => true }) });
    const caption = 'FAKE private caption\n at Dishoom (kings/cross.ts:7:1)\nbye';
    const err = new DrizzleQueryError('insert into posts values ($1)', [caption], new Error('duplicate key'));
    Sentry.captureException(err); // an uncaught one
    reportError(err, { eventId: 'e1' }); // one we report
    await Sentry.flush(1000);
    await Sentry.close();
    expect(sent.join()).toContain('Database query failed: duplicate key');
    expect(sent.join()).not.toMatch(/FAKE private|Dishoom|kings/);
  });
});

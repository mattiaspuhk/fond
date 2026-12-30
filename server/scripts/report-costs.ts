/**
 * pnpm report:costs
 *
 * What Fond costs for each save and each post read, by week, and how much of today's limits is spent. Shows the last
 * 12 weeks of the database in DATABASE_URL. The numbers come from the view costs_by_week.
 */
import { desc } from 'drizzle-orm';
import { connect } from '../src/db/client.ts';
import { costsByWeek } from '../src/db/schema.ts';
import { spentToday } from '../src/jobs/spending.ts';
import { loadLimits, required } from '../src/lib/config.ts';

const dollars = (amount: number | null): string => (amount === null ? '-' : `$${amount.toFixed(4)}`);

const { db, close } = connect(required('DATABASE_URL'));
try {
  const weeks = await db.select().from(costsByWeek).orderBy(desc(costsByWeek.week)).limit(12);
  if (weeks.length) {
    console.table(Object.fromEntries(weeks.map((w) => [w.week, { cost: dollars(w.costUsd), saves: w.saves, 'per save': dollars(w.perSave), 'posts read': w.postsRead, 'per post read': dollars(w.perPostRead) }])));
  } else {
    console.log('Nothing has been saved or read yet.');
  }
  const limits = loadLimits();
  console.log(`Spent today: ${dollars(await spentToday(db))}. The limit is ${dollars(limits.everyone)} a day for everyone and ${dollars(limits.person)} for each person, unless the worker has other settings.`);
} finally {
  await close();
}

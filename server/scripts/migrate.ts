import { runMigrations } from '../src/db/client.ts';
import { required } from '../src/lib/config.ts';

await runMigrations(required('DATABASE_URL'));
console.log('Migrations applied.');

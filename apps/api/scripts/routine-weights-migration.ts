import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function migration(name: string): string {
  return readFileSync(join(__dirname, '../prisma/migrations', name, 'migration.sql'), 'utf8');
}

const previousSql = migration('20261202125559_routine_weights');
const oldBackfill = previousSql.split('-- BEGIN BACKFILL CANDIDATES\n')[1]?.split('\nCOMMIT;')[0];
if (!oldBackfill) throw new Error('Published routine weight backfill SQL is missing.');

export const previousRoutineWeightBackfill = oldBackfill;

const correctionSql = migration('20261203122752_chronological_routine_weights');
const candidates = correctionSql.split('-- BEGIN CORRECTION CANDIDATES\n')[1]?.split('-- END CORRECTION CANDIDATES')[0];
if (!candidates) throw new Error('Routine weight correction SQL is missing its candidate markers.');

export const routineWeightCandidates = candidates;
// Tests execute the same statements within their Prisma transaction.
export const routineWeightCorrection = correctionSql.split('-- NEXT STATEMENT\n').slice(1)
  .map(statement => statement.replace(/\nCOMMIT;\s*$/, '').trim());

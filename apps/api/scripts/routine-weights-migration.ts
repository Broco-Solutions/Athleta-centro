import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const previousRoutineWeightMigration = '20261202125559_routine_weights';
export const routineWeightMigration = '20261203122752_chronological_routine_weights';

const sql = readFileSync(join(__dirname, '../prisma/migrations', routineWeightMigration, 'migration.sql'), 'utf8');

function commonTableExpressions(section: string): string {
  const body = sql.split(`-- BEGIN ${section}\n`)[1]?.split(`-- END ${section}`)[0];
  if (!body) throw new Error(`Missing SQL section: ${section}`);
  return body.trim().replace(/^WITH /, '');
}

export const routineWeightCandidates = commonTableExpressions('CORRECTION CANDIDATES');
export const derivedRoutineWeights = commonTableExpressions('DERIVED WEIGHTS');

// The integration suite also exercises the whole file through Prisma Migrate.
export const routineWeightStatements = sql.split('-- NEXT STATEMENT\n').slice(1)
  .map(statement => statement.replace(/\nCOMMIT;\s*$/, '').trim());

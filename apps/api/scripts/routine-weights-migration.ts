import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sql = readFileSync(join(__dirname, '../prisma/migrations/20261202125559_routine_weights/migration.sql'), 'utf8');
const candidateMarker = '-- BEGIN BACKFILL CANDIDATES\n';
const endMarker = '-- END BACKFILL CANDIDATES\n';
const [, candidatesAndInsert] = sql.split(candidateMarker);
const [candidates, insert] = candidatesAndInsert?.split(endMarker) ?? [];
if (!candidates || !insert) throw new Error('Routine weight backfill SQL is missing its candidate markers.');

export const routineWeightCandidates = candidates;
export const routineWeightBackfill = candidates + insert.split('\nCOMMIT;')[0];

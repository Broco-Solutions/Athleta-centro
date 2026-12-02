import { readFileSync, writeFileSync } from 'node:fs';
import { Prisma, PrismaClient } from '@prisma/client';
import { routineWeightCandidates } from './routine-weights-migration';

type Counts = Record<string, number>;
type Digest = { table_name: string; digest: string; has_weight: boolean };
type Snapshot = { counts: Counts; digests: Digest[] };

const [phase, baselinePath] = process.argv.slice(2);
if ((phase !== 'before' && phase !== 'after') || !baselinePath || !process.env.DATABASE_URL) {
  throw new Error('Uso: tsx scripts/verify-routine-weights.ts <before|after> <archivo-privado.json> con DATABASE_URL explícita.');
}
const prisma = new PrismaClient();

async function verify(): Promise<void> {
  const snapshot = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
    const [counts] = await tx.$queryRaw<Counts[]>`
      SELECT count(DISTINCT person_id)::int AS personas,
             count(DISTINCT routine_id)::int AS rutinas,
             count(*) FILTER (WHERE date IS NULL AND month IS NOT NULL)::int AS registros_mensuales,
             count(*)::int AS registros_originales,
             (SELECT count(*)::int FROM sala_training_record_exercises) AS ejercicios_originales,
             (SELECT count(weight_kg)::int FROM sala_training_record_exercises) AS pesos_originales_no_nulos
      FROM sala_training_records`;
    // Compare all columns, including original IDs, timestamps, weights and snapshots.
    const digests = await tx.$queryRaw<Digest[]>`
      SELECT 'registros' AS table_name, encode(sha256(convert_to(to_jsonb(r)::text, 'UTF8')), 'hex') AS digest,
             false AS has_weight FROM sala_training_records r
      UNION ALL
      SELECT 'ejercicios', encode(sha256(convert_to(to_jsonb(e)::text, 'UTF8')), 'hex'), e.weight_kg IS NOT NULL
      FROM sala_training_record_exercises e`;
    const [recovery] = await tx.$queryRaw<Counts[]>(Prisma.raw(`
      ${routineWeightCandidates}
      SELECT (SELECT count(*)::int FROM winners) AS pesos_esperados,
             (SELECT count(*)::int FROM ranked_weeks WHERE recency > 4) AS semanas_anteriores_solo_en_historial,
             ((SELECT count(weight_kg) FROM monthly) - (SELECT count(*) FROM eligible))::int AS historicos_ambiguos${phase === 'after' ? `,
             (SELECT count(weight_kg)::int FROM sala_routine_weights) AS pesos_operativos_no_nulos,
             (SELECT count(*)::int FROM winners w JOIN sala_routine_weights s
               USING (routine_id, routine_day_id, routine_exercise_id, week_number)
               WHERE s.weight_kg IS NOT DISTINCT FROM w.weight_kg AND s.exercise_name = w.exercise_name
                 AND s.updated_at = w.updated_at) AS pesos_recuperados_exactos,
             (SELECT count(*)::int FROM sala_routine_weights s WHERE NOT EXISTS (
               SELECT 1 FROM winners w WHERE (w.routine_id, w.routine_day_id, w.routine_exercise_id, w.week_number) =
                 (s.routine_id, s.routine_day_id, s.routine_exercise_id, s.week_number))) AS casilleros_inesperados` : ''}
    `));
    return { counts: { ...counts, ...recovery }, digests };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 120_000 });

  if (phase === 'before') {
    writeFileSync(baselinePath!, JSON.stringify(snapshot satisfies Snapshot), { mode: 0o600, flag: 'wx' });
    process.stdout.write(JSON.stringify(snapshot.counts, null, 2) + '\n');
    if (snapshot.counts.historicos_ambiguos) process.exitCode = 1;
    return;
  }

  const baseline = JSON.parse(readFileSync(baselinePath!, 'utf8')) as Snapshot;
  const now = new Set(snapshot.digests.map(row => row.digest));
  const original = new Set(baseline.digests.map(row => row.digest));
  const unchanged = baseline.digests.filter(row => now.has(row.digest));
  const changedRows = baseline.digests.length - unchanged.length;
  const unexpectedRows = snapshot.digests.filter(row => !original.has(row.digest)).length;
  const recoveryMismatches = (snapshot.counts.pesos_esperados ?? 0) - (snapshot.counts.pesos_recuperados_exactos ?? 0);
  const conflicts = (snapshot.counts.historicos_ambiguos ?? 0) + changedRows + unexpectedRows
    + recoveryMismatches + (snapshot.counts.casilleros_inesperados ?? 0);
  process.stdout.write(JSON.stringify({
    ...snapshot.counts,
    registros_historicos_intactos: unchanged.filter(row => row.table_name === 'registros').length,
    ejercicios_historicos_intactos: unchanged.filter(row => row.table_name === 'ejercicios').length,
    pesos_historicos_intactos: unchanged.filter(row => row.has_weight).length,
    filas_originales_modificadas_o_ausentes: changedRows,
    filas_historicas_sin_equivalente_previo: unexpectedRows,
    pesos_operativos_con_diferencias: recoveryMismatches,
    conflictos_e_inconsistencias: conflicts,
  }, null, 2) + '\n');
  if (conflicts) process.exitCode = 1;
}

void verify().catch(() => {
  process.stderr.write('Falló la verificación de solo lectura de pesos por rutina. Revisá la conexión, la fase y el archivo de referencia.\n');
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());

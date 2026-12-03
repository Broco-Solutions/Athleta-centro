import { readFileSync, writeFileSync } from 'node:fs';
import { Prisma, PrismaClient } from '@prisma/client';
import { routineWeightCandidates } from './routine-weights-migration';

type Counts = Record<string, number>;
type Digest = { table_name: string; id: string; digest: string; positive: boolean };
type Operational = { slot: string; id: string | null; digest: string };
type Snapshot = { counts: Counts; digests: Digest[]; expected: Operational[] };

const [phase, baselinePath] = process.argv.slice(2);
if (!['simulate', 'before', 'after'].includes(phase ?? '') || !baselinePath || !process.env.DATABASE_URL) {
  throw new Error('Uso: tsx scripts/verify-routine-weights.ts <simulate|before|after> <archivo-privado.json> con DATABASE_URL explícita.');
}
const prisma = new PrismaClient();
const candidates = Prisma.raw(routineWeightCandidates);

async function verify(path: string): Promise<void> {
  const snapshot = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
    const [counts] = await tx.$queryRaw<Counts[]>`
      ${candidates}
      SELECT
        (SELECT count(DISTINCT person_id)::int FROM monthly) AS alumnos_afectados,
        (SELECT count(*)::int FROM affected) AS rutinas_afectadas,
        (SELECT count(DISTINCT (person_id, routine_id, routine_day_id, routine_exercise_id))::int FROM monthly) AS ejercicios_afectados,
        (SELECT count(*)::int FROM sala_training_records) AS registros_originales,
        (SELECT count(*)::int FROM sala_training_record_exercises) AS ejercicios_originales,
        (SELECT count(*)::int FROM monthly WHERE weight_kg > 0 AND weight_kg < 'NaN'::numeric) AS pesos_positivos_mensuales,
        (SELECT count(*)::int FROM monthly WHERE weight_kg = 0) AS ceros_mensuales_excluidos,
        (SELECT count(*)::int FROM monthly WHERE weight_kg IS NULL) AS pesos_mensuales_nulos,
        (SELECT count(*)::int FROM winners) AS pesos_esperados,
        (SELECT count(*)::int FROM chronological WHERE slot_number > 4) AS pesos_adicionales_en_historial,
        (SELECT count(*)::int FROM routine_status WHERE action = 'conflict') AS rutinas_en_conflicto,
        (SELECT count(*)::int FROM existing JOIN routine_status USING (routine_id) WHERE action = 'conflict') AS registros_operativos_en_conflicto,
        (SELECT coalesce(sum(incompatible), 0)::int FROM affected) AS referencias_incompatibles,
        (SELECT count(*)::int FROM sala_routine_weights s WHERE NOT EXISTS
          (SELECT 1 FROM affected a WHERE a.routine_id = s.routine_id)) AS registros_operativos_fuera_del_alcance
    `;
    if (!counts) throw new Error('Missing migration audit counts.');
    // Fingerprint all original columns, including IDs, timestamps, weights and prescriptions.
    const digests = await tx.$queryRaw<Digest[]>`
      SELECT 'registros' AS table_name, r.id::text, encode(sha256(convert_to(to_jsonb(r)::text, 'UTF8')), 'hex') AS digest,
             false AS positive FROM sala_training_records r
      UNION ALL
      SELECT 'ejercicios', e.id::text, encode(sha256(convert_to(to_jsonb(e)::text, 'UTF8')), 'hex'),
             coalesce(e.weight_kg > 0 AND e.weight_kg < 'NaN'::numeric, false)
      FROM sala_training_record_exercises e
    `;
    const actual = await tx.$queryRaw<Operational[]>`
      SELECT concat_ws(':', routine_id, routine_day_id, routine_exercise_id, week_number) AS slot, id::text,
             encode(sha256(convert_to((to_jsonb(s) - 'id')::text, 'UTF8')), 'hex') AS digest
      FROM sala_routine_weights s
    `;
    if (phase === 'after') return { counts, digests, actual };

    const expected = await tx.$queryRaw<Operational[]>`
      ${candidates}
      SELECT concat_ws(':', w.routine_id, w.routine_day_id, w.routine_exercise_id, w.week_number) AS slot,
             s.id::text, encode(sha256(convert_to(to_jsonb(w)::text, 'UTF8')), 'hex') AS digest
      FROM winners w LEFT JOIN existing s USING (routine_id, routine_day_id, routine_exercise_id, week_number)
      UNION ALL
      SELECT concat_ws(':', s.routine_id, s.routine_day_id, s.routine_exercise_id, s.week_number),
             s.id::text, encode(sha256(convert_to((to_jsonb(s) - 'id')::text, 'UTF8')), 'hex')
      FROM sala_routine_weights s WHERE NOT EXISTS (SELECT 1 FROM affected a WHERE a.routine_id = s.routine_id)
    `;
    const history = await tx.$queryRaw`
      ${candidates}
      SELECT r.id AS record_id, e.id AS entry_id, r.person_id, r.routine_id, r.routine_day_id, e.routine_exercise_id,
             r.date::text, r.month, r.week_number, r.updated_at::text, e.weight_kg::text,
             CASE WHEN c.slot_number <= 4 THEN c.slot_number END AS target_week,
             CASE WHEN r.date IS NOT NULL THEN 'por fecha'
                  WHEN m.compatible IS FALSE THEN 'referencia incompatible'
                  WHEN e.weight_kg IS NULL THEN 'vacío'
                  WHEN e.weight_kg = 0 THEN 'cero'
                  WHEN c.slot_number > 4 THEN 'adicional'
                  WHEN c.slot_number IS NOT NULL THEN 'operativo'
                  ELSE 'fuera del ordenamiento' END AS disposition
      FROM sala_training_records r
      LEFT JOIN sala_training_record_exercises e ON e.record_id = r.id
      LEFT JOIN checked m ON m.entry_id = e.id
      LEFT JOIN chronological c ON c.entry_id = e.id
      ORDER BY r.person_id, r.routine_id, r.routine_day_id, e.routine_exercise_id, r.month, r.week_number, r.id, e.id
    `;
    const conflicts = await tx.$queryRaw`
      ${candidates}
      SELECT rs.routine_id, s.id AS operational_id, s.routine_day_id, s.routine_exercise_id, s.week_number,
             s.exercise_name, s.weight_kg::text, s.updated_at::text, d.version,
             d.exercise_name AS different_name, d.weight_kg::text AS different_weight, d.updated_at::text AS different_timestamp
      FROM differences d
      JOIN routine_status rs USING (routine_id)
      LEFT JOIN existing s USING (routine_id, routine_day_id, routine_exercise_id, week_number)
      WHERE rs.action = 'conflict'
    `;
    return { counts, digests, actual, expected, history, conflicts };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 120_000 });

  if (snapshot.expected) {
    const baseline: Snapshot = { ...snapshot, expected: snapshot.expected };
    writeFileSync(path, JSON.stringify(baseline, null, 2), { mode: 0o600, flag: 'wx' });
    process.stdout.write(JSON.stringify(snapshot.counts, null, 2) + '\n');
    if (snapshot.counts.rutinas_en_conflicto || snapshot.counts.referencias_incompatibles) process.exitCode = 1;
    return;
  }

  const baseline = JSON.parse(readFileSync(path, 'utf8')) as Snapshot;
  const rowKey = (row: Digest) => `${row.table_name}:${row.id}`;
  const now = new Map(snapshot.digests.map(row => [rowKey(row), row]));
  const original = new Set(baseline.digests.map(rowKey));
  const changed = baseline.digests.filter(row => now.get(rowKey(row))?.digest !== row.digest);
  const unexpectedRows = snapshot.digests.filter(row => !original.has(rowKey(row))).length;
  const actual = new Map(snapshot.actual.map(row => [row.slot, row]));
  const expected = new Set(baseline.expected.map(row => row.slot));
  const operationalDifferences = baseline.expected.filter(row => {
    const persisted = actual.get(row.slot);
    return persisted?.digest !== row.digest || (row.id !== null && persisted.id !== row.id);
  }).length + snapshot.actual.filter(row => !expected.has(row.slot)).length;
  const inconsistencies = (baseline.counts.rutinas_en_conflicto ?? 0) + (snapshot.counts.referencias_incompatibles ?? 0)
    + (snapshot.counts.rutinas_en_conflicto ?? 0) + changed.length + unexpectedRows + operationalDifferences;
  process.stdout.write(JSON.stringify({
    ...snapshot.counts,
    registros_originales_antes: baseline.counts.registros_originales,
    ejercicios_originales_antes: baseline.counts.ejercicios_originales,
    filas_originales_modificadas_o_ausentes: changed.length,
    pesos_positivos_originales_modificados_o_ausentes: changed.filter(row => row.positive).length,
    filas_historicas_sin_equivalente_previo: unexpectedRows,
    casilleros_operativos_con_diferencias: operationalDifferences,
    conflictos_e_inconsistencias: inconsistencies,
  }, null, 2) + '\n');
  if (inconsistencies) process.exitCode = 1;
}

void verify(baselinePath).catch(() => {
  process.stderr.write('Falló la verificación de solo lectura. Revisá la conexión, la fase y el archivo privado.\n');
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());

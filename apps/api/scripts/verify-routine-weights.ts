import { readFileSync, writeFileSync } from 'node:fs';
import { Prisma, PrismaClient } from '@prisma/client';
import { derivedRoutineWeights, routineWeightCandidates } from './routine-weights-migration';

type Counts = Record<string, number>;
type Operational = { slot: string; digest: string; identity: string | null };
type Snapshot = { history: string; expected: Operational[] };

const [phase, baselinePath] = process.argv.slice(2);
if (!['simulate', 'before', 'after'].includes(phase ?? '') || !baselinePath || !process.env.DATABASE_URL) {
  throw new Error('Uso: tsx scripts/verify-routine-weights.ts <simulate|before|after> <archivo-privado.json> con DATABASE_URL explícita.');
}
const prisma = new PrismaClient();

async function verify(path: string): Promise<void> {
  const before = phase !== 'after';
  const snapshot = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
    const [summary] = await tx.$queryRaw<(Counts & { history: string })[]>`
      WITH ${Prisma.raw(routineWeightCandidates)}, ${Prisma.raw(derivedRoutineWeights)},
      originals AS (
        SELECT to_jsonb(r)::text AS row FROM sala_training_records r
        UNION ALL SELECT to_jsonb(e)::text FROM sala_training_record_exercises e
      )
      SELECT
        (SELECT count(*)::int FROM sala_training_records) AS registros_originales,
        (SELECT count(*)::int FROM sala_training_record_exercises) AS ejercicios_originales,
        (SELECT count(*)::int FROM monthly WHERE weight_kg = 0) AS ceros_mensuales,
        (SELECT count(*)::int FROM monthly WHERE weight_kg IS NULL) AS pesos_mensuales_nulos,
        (SELECT count(*)::int FROM winners) AS primeros_cuatro_casilleros,
        (SELECT count(*)::int FROM chronological WHERE week_number > 4) AS pesos_adicionales_en_historial,
        (SELECT count(*)::int FROM monthly WHERE weight_kg > 0 AND weight_kg < 'NaN'::numeric)
          - (SELECT count(*)::int FROM chronological) AS pesos_con_referencias_incompatibles,
        (SELECT count(*)::int FROM derived) AS filas_de_la_primera_migracion,
        (SELECT count(*)::int FROM sala_routine_weights) - (SELECT count(*)::int FROM derived) AS otras_filas_operativas,
        (SELECT encode(sha256(convert_to(coalesce(string_agg(
           encode(sha256(convert_to(row, 'UTF8')), 'hex'), '' ORDER BY row), ''), 'UTF8')), 'hex')
         FROM originals) AS history
    `;
    if (!summary) throw new Error('Missing migration audit summary.');
    const { history, ...counts } = summary;
    const weights = await tx.$queryRaw<Operational[]>`
      WITH ${Prisma.raw(routineWeightCandidates)}, ${Prisma.raw(derivedRoutineWeights)},
      preserved AS (
        SELECT w.* FROM sala_routine_weights w
        WHERE NOT ${before} OR NOT EXISTS (SELECT 1 FROM derived d WHERE d.id = w.id)
      ),
      result AS (
        SELECT to_jsonb(p) - 'id' AS weight, p.id FROM preserved p
        UNION ALL
        SELECT to_jsonb(w), NULL::uuid FROM winners w
        WHERE ${before} AND NOT EXISTS (
          SELECT 1 FROM preserved p
          WHERE (p.routine_id, p.routine_day_id, p.routine_exercise_id, p.week_number) =
                (w.routine_id, w.routine_day_id, w.routine_exercise_id, w.week_number)
        )
      )
      SELECT encode(sha256(convert_to(concat_ws(':', weight->>'routine_id', weight->>'routine_day_id',
               weight->>'routine_exercise_id', weight->>'week_number'), 'UTF8')), 'hex') AS slot,
             encode(sha256(convert_to(weight::text, 'UTF8')), 'hex') AS digest,
             encode(sha256(convert_to(id::text, 'UTF8')), 'hex') AS identity
      FROM result
    `;
    return { counts, history, weights };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 120_000 });

  if (before) {
    const baseline: Snapshot = { history: snapshot.history, expected: snapshot.weights };
    writeFileSync(path, JSON.stringify(baseline), { mode: 0o600, flag: 'wx' });
    process.stdout.write(JSON.stringify(snapshot.counts, null, 2) + '\n');
    return;
  }

  const baseline = JSON.parse(readFileSync(path, 'utf8')) as Snapshot;
  const actual = new Map(snapshot.weights.map(row => [row.slot, row]));
  const expectedSlots = new Set(baseline.expected.map(row => row.slot));
  const differences = baseline.expected.filter(row => {
    const persisted = actual.get(row.slot);
    return persisted?.digest !== row.digest || (row.identity !== null && persisted.identity !== row.identity);
  }).length + snapshot.weights.filter(row => !expectedSlots.has(row.slot)).length;
  const historyChanged = baseline.history !== snapshot.history;
  process.stdout.write(JSON.stringify({
    ...snapshot.counts,
    historial_modificado: historyChanged,
    casilleros_operativos_con_diferencias: differences,
  }, null, 2) + '\n');
  if (historyChanged || differences) process.exitCode = 1;
}

function safeError(error: unknown): string {
  const messages: Record<string, string> = {
    P1000: 'Falló la autenticación en PostgreSQL.',
    P1001: 'No se pudo conectar a PostgreSQL.',
    P1003: 'La base PostgreSQL indicada no existe.',
    P1010: 'El usuario no tiene acceso a la base.',
    P1012: 'La configuración de conexión no es válida.',
    P1013: 'La URL de PostgreSQL no es válida.',
    P1017: 'PostgreSQL cerró la conexión.',
    P2028: 'La transacción de verificación se cerró o venció.',
    '42P01': 'Falta una tabla. Revisá si se aplicó la primera migración de pesos.',
    '42703': 'Falta una columna esperada por el verificador.',
    '42501': 'El usuario no tiene permisos para leer las tablas consultadas.',
    '55P03': 'PostgreSQL no pudo adquirir un bloqueo.',
    '57014': 'PostgreSQL canceló la consulta.',
    EEXIST: 'El archivo privado ya existe. Elegí una ruta nueva.',
    ENOENT: 'El archivo privado o su directorio no existe.',
    EACCES: 'El archivo privado o su directorio no es accesible.',
  };
  const code = error instanceof Prisma.PrismaClientKnownRequestError
    ? error.meta?.code ?? error.code
    : error instanceof Prisma.PrismaClientInitializationError ? error.errorCode
    : typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (typeof code === 'string' && /^(P\d{4}|[0-9A-Z]{5}|E[A-Z]+)$/.test(code)) {
    return `${code} — ${Object.hasOwn(messages, code) ? messages[code] : 'Falló la operación de verificación.'}`;
  }
  if (error instanceof SyntaxError || error instanceof TypeError) return 'El archivo privado tiene un formato inválido.';
  return 'Falló la verificación de solo lectura.';
}

void verify(baselinePath).catch((error: unknown) => {
  process.stderr.write(`Error de verificación: ${safeError(error)}\n`);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());

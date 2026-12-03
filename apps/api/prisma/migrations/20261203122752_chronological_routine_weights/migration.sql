BEGIN;

-- NEXT STATEMENT
SET LOCAL lock_timeout = '5s';

-- NEXT STATEMENT
LOCK TABLE routines, routine_days, routine_exercises, sala_training_records,
  sala_training_record_exercises IN SHARE MODE;

-- NEXT STATEMENT
LOCK TABLE sala_routine_weights IN SHARE ROW EXCLUSIVE MODE;

-- NEXT STATEMENT
-- The published migration created the primary key and inserted its rows in
-- one transaction. Subsequent application inserts and edits have a different
-- xmin. The ledger and timestamp checks also protect logical restores and
-- rows for which that provenance is unavailable.
-- BEGIN DERIVED WEIGHTS
WITH derived AS (
  SELECT w.id
  FROM sala_routine_weights w
  JOIN pg_catalog.pg_constraint pk
    ON pk.conrelid = 'sala_routine_weights'::regclass AND pk.contype = 'p' AND pk.xmin = w.xmin
  JOIN _prisma_migrations m ON m.migration_name = '20261202125559_routine_weights'
  WHERE m.finished_at IS NOT NULL AND m.rolled_back_at IS NULL
    AND pk.xmin::text NOT IN ('0', '1', '2')
    AND age(pk.xmin) > age(m.xmin)
    AND w.updated_at < m.started_at
)
-- END DERIVED WEIGHTS
DELETE FROM sala_routine_weights w USING derived WHERE w.id = derived.id;

-- NEXT STATEMENT
-- BEGIN CORRECTION CANDIDATES
WITH monthly AS (
  SELECT r.person_id, r.routine_id, r.routine_day_id, r.month, r.week_number, r.updated_at,
         e.routine_exercise_id, e.exercise_definition_id, e.exercise_name, e.weight_kg
  FROM sala_training_records r
  JOIN sala_training_record_exercises e ON e.record_id = r.id
  WHERE r.date IS NULL AND r.month IS NOT NULL AND r.week_number IS NOT NULL
),
ambiguous AS (
  SELECT routine_exercise_id
  FROM monthly
  GROUP BY routine_exercise_id
  HAVING count(DISTINCT (person_id, routine_id, routine_day_id, exercise_definition_id)) > 1
),
chronological AS (
  SELECT m.routine_id, m.routine_day_id, m.routine_exercise_id, m.exercise_name, m.weight_kg, m.updated_at,
         row_number() OVER (
           PARTITION BY m.person_id, m.routine_id, m.routine_day_id, m.routine_exercise_id
           ORDER BY m.month, m.week_number
         )::integer AS week_number
  FROM monthly m
  JOIN routines r ON r.id = m.routine_id AND r.person_id = m.person_id
  JOIN routine_days d ON d.id = m.routine_day_id AND d.routine_id = m.routine_id
  LEFT JOIN routine_exercises e ON e.id = m.routine_exercise_id
  WHERE m.weight_kg > 0 AND m.weight_kg < 'NaN'::numeric
    AND NOT EXISTS (SELECT 1 FROM ambiguous a WHERE a.routine_exercise_id = m.routine_exercise_id)
    AND (e.id IS NULL OR (e.routine_day_id = m.routine_day_id AND e.exercise_definition_id = m.exercise_definition_id))
),
winners AS (
  SELECT * FROM chronological WHERE week_number <= 4
)
-- END CORRECTION CANDIDATES
INSERT INTO sala_routine_weights
  (id, routine_id, routine_day_id, routine_exercise_id, week_number, exercise_name, weight_kg, updated_at)
SELECT gen_random_uuid(), routine_id, routine_day_id, routine_exercise_id, week_number, exercise_name, weight_kg, updated_at
FROM winners
ON CONFLICT (routine_id, routine_day_id, routine_exercise_id, week_number) DO NOTHING;

COMMIT;

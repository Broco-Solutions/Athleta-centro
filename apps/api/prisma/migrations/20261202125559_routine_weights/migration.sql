BEGIN;

-- CreateTable
CREATE TABLE "sala_routine_weights" (
    "id" UUID NOT NULL,
    "routine_id" UUID NOT NULL,
    "routine_day_id" UUID NOT NULL,
    "routine_exercise_id" UUID NOT NULL,
    "exercise_name" VARCHAR(120) NOT NULL,
    "week_number" INTEGER NOT NULL,
    "weight_kg" DECIMAL(65,30),
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "sala_routine_weights_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sala_routine_weights_day_idx" ON "sala_routine_weights"("routine_day_id", "routine_id");

-- CreateIndex
CREATE UNIQUE INDEX "sala_routine_weights_slot_key" ON "sala_routine_weights"("routine_id", "routine_day_id", "routine_exercise_id", "week_number");

-- CreateIndex
CREATE UNIQUE INDEX "routine_days_id_routine_id_key" ON "routine_days"("id", "routine_id");

-- AddForeignKey
ALTER TABLE "sala_routine_weights" ADD CONSTRAINT "sala_routine_weights_routine_day_id_routine_id_fkey" FOREIGN KEY ("routine_day_id", "routine_id") REFERENCES "routine_days"("id", "routine_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "sala_routine_weights"
  ADD CONSTRAINT "sala_routine_weights_week_check" CHECK ("week_number" BETWEEN 1 AND 4),
  ADD CONSTRAINT "sala_routine_weights_kg_check"
    CHECK ("weight_kg" IS NULL OR ("weight_kg" >= 0 AND "weight_kg" < 'NaN'::numeric));

-- The backfill and verification tool share the exact same candidate query.
-- BEGIN BACKFILL CANDIDATES
WITH monthly AS (
  SELECT r.person_id, r.routine_id, r.routine_day_id, r.month, r.week_number,
         r.updated_at, e.routine_exercise_id,
         e.exercise_definition_id, e.exercise_name, e.weight_kg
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
eligible AS (
  SELECT m.*
  FROM monthly m
  JOIN routines r ON r.id = m.routine_id AND r.person_id = m.person_id
  JOIN routine_days d ON d.id = m.routine_day_id AND d.routine_id = m.routine_id
  LEFT JOIN routine_exercises e ON e.id = m.routine_exercise_id
  WHERE m.weight_kg IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM ambiguous a WHERE a.routine_exercise_id = m.routine_exercise_id)
    AND (e.id IS NULL OR (e.routine_day_id = m.routine_day_id
                         AND e.exercise_definition_id = m.exercise_definition_id))
),
used_weeks AS (
  SELECT DISTINCT routine_id, month, week_number
  FROM eligible
),
ranked_weeks AS (
  SELECT *, row_number() OVER (PARTITION BY routine_id ORDER BY month DESC, week_number DESC) AS recency
  FROM used_weeks
),
operational_weeks AS (
  SELECT routine_id, month, week_number,
         (row_number() OVER (PARTITION BY routine_id ORDER BY month, week_number))::integer AS slot_number
  FROM ranked_weeks
  WHERE recency <= 4
),
winners AS (
  SELECT e.routine_id, e.routine_day_id, e.routine_exercise_id, e.exercise_name,
         w.slot_number AS week_number, e.weight_kg, e.updated_at
  FROM eligible e
  JOIN operational_weeks w USING (routine_id, month, week_number)
)
-- END BACKFILL CANDIDATES
INSERT INTO sala_routine_weights
  (id, routine_id, routine_day_id, routine_exercise_id, exercise_name, week_number, weight_kg, updated_at)
SELECT gen_random_uuid(), routine_id, routine_day_id, routine_exercise_id, exercise_name, week_number, weight_kg, updated_at
FROM winners w
-- Preserve the entire alignment once a routine has operational rows, even if
-- a later correction adds a weight to a previously empty historical week.
WHERE NOT EXISTS (SELECT 1 FROM sala_routine_weights saved WHERE saved.routine_id = w.routine_id)
ON CONFLICT (routine_id, routine_day_id, routine_exercise_id, week_number) DO NOTHING;

COMMIT;

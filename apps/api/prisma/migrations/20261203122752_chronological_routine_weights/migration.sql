BEGIN;

-- Block concurrent history, prescription and operational writes until the plan is applied.
-- Keep reads available and fail promptly if writers have not been paused.
-- NEXT STATEMENT
SET LOCAL lock_timeout = '5s';
-- NEXT STATEMENT
LOCK TABLE routines, routine_days, routine_exercises, sala_training_records,
  sala_training_record_exercises IN SHARE MODE;
-- NEXT STATEMENT
LOCK TABLE sala_routine_weights IN SHARE ROW EXCLUSIVE MODE;

-- NEXT STATEMENT
CREATE TEMP TABLE routine_weight_correction_plan ON COMMIT DROP AS
-- BEGIN CORRECTION CANDIDATES
WITH monthly AS (
  SELECT r.id AS record_id, e.id AS entry_id, r.person_id, r.routine_id, r.routine_day_id,
         r.month, r.week_number, r.updated_at, e.routine_exercise_id,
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
checked AS (
  SELECT m.*,
         (r.id IS NOT NULL AND d.id IS NOT NULL AND a.routine_exercise_id IS NULL
          AND (e.id IS NULL OR (e.routine_day_id = m.routine_day_id
                               AND e.exercise_definition_id = m.exercise_definition_id))) AS compatible
  FROM monthly m
  LEFT JOIN routines r ON r.id = m.routine_id AND r.person_id = m.person_id
  LEFT JOIN routine_days d ON d.id = m.routine_day_id AND d.routine_id = m.routine_id
  LEFT JOIN routine_exercises e ON e.id = m.routine_exercise_id
  LEFT JOIN ambiguous a ON a.routine_exercise_id = m.routine_exercise_id
),
eligible AS (
  SELECT * FROM checked WHERE compatible AND weight_kg IS NOT NULL
),
-- Reproduce the published backfill, including zeroes and its routine-wide calendar.
used_weeks AS (
  SELECT DISTINCT routine_id, month, week_number FROM eligible
),
ranked_weeks AS (
  SELECT *, row_number() OVER (PARTITION BY routine_id ORDER BY month DESC, week_number DESC) AS recency
  FROM used_weeks
),
operational_weeks AS (
  SELECT routine_id, month, week_number,
         row_number() OVER (PARTITION BY routine_id ORDER BY month, week_number)::integer AS slot_number
  FROM ranked_weeks
  WHERE recency <= 4
),
old_winners AS (
  SELECT e.routine_id, e.routine_day_id, e.routine_exercise_id, w.slot_number AS week_number,
         e.exercise_name, e.weight_kg, e.updated_at
  FROM eligible e
  JOIN operational_weeks w USING (routine_id, month, week_number)
),
chronological AS (
  SELECT *, row_number() OVER (
    PARTITION BY person_id, routine_id, routine_day_id, routine_exercise_id
    ORDER BY month, week_number, record_id, entry_id
  )::integer AS slot_number
  FROM eligible
  WHERE weight_kg > 0 AND weight_kg < 'NaN'::numeric
),
winners AS (
  SELECT routine_id, routine_day_id, routine_exercise_id, slot_number AS week_number,
         exercise_name, weight_kg, updated_at
  FROM chronological
  WHERE slot_number <= 4
),
affected AS (
  SELECT routine_id, count(*) FILTER (WHERE NOT compatible)::integer AS incompatible
  FROM checked GROUP BY routine_id
),
existing AS (
  SELECT s.* FROM sala_routine_weights s JOIN affected a USING (routine_id)
),
-- Compare both directions, including every slot key, snapshot name, value and timestamp.
-- The previous backfill generated random surrogate IDs, so those cannot be reconstructed.
expected_versions AS (
  SELECT 'old' AS version, * FROM old_winners
  UNION ALL
  SELECT 'new' AS version, * FROM winners
),
existing_versions AS (
  SELECT version, routine_id, routine_day_id, routine_exercise_id, week_number,
         exercise_name, weight_kg, updated_at
  FROM existing CROSS JOIN (VALUES ('old'), ('new')) v(version)
),
differences AS (
  (SELECT * FROM expected_versions EXCEPT SELECT * FROM existing_versions)
  UNION ALL
  (SELECT * FROM existing_versions EXCEPT SELECT * FROM expected_versions)
),
mismatches AS (
  SELECT routine_id, bool_or(version = 'old') AS differs_from_old,
         bool_or(version = 'new') AS differs_from_new
  FROM differences GROUP BY routine_id
),
populated AS (
  SELECT DISTINCT routine_id FROM existing
),
routine_status AS (
  SELECT a.*,
         CASE WHEN NOT coalesce(m.differs_from_new, false) THEN 'aligned'
              WHEN p.routine_id IS NULL THEN 'insert'
              WHEN NOT coalesce(m.differs_from_old, false) THEN 'correct'
              ELSE 'conflict' END AS action
  FROM affected a
  LEFT JOIN mismatches m USING (routine_id)
  LEFT JOIN populated p USING (routine_id)
)
-- END CORRECTION CANDIDATES
SELECT rs.routine_id, rs.action, rs.incompatible, s.id AS existing_id,
       w.routine_day_id, w.routine_exercise_id, w.week_number, w.exercise_name, w.weight_kg, w.updated_at
FROM existing s
FULL JOIN winners w USING (routine_id, routine_day_id, routine_exercise_id, week_number)
RIGHT JOIN routine_status rs ON rs.routine_id = coalesce(s.routine_id, w.routine_id);

-- NEXT STATEMENT
DO $$
DECLARE
  conflict_count integer;
  incompatible_count integer;
BEGIN
  SELECT count(DISTINCT routine_id) FILTER (WHERE action = 'conflict'),
         count(DISTINCT routine_id) FILTER (WHERE incompatible > 0)
  INTO conflict_count, incompatible_count
  FROM routine_weight_correction_plan;

  IF conflict_count > 0 OR incompatible_count > 0 THEN
    RAISE EXCEPTION 'Routine weight correction aborted: % routines with operational conflicts, % routines with incompatible historical references. Run the read-only verifier.',
      conflict_count, incompatible_count;
  END IF;
END
$$;

-- Remove only obsolete operational slots in a routine whose entire old result matched.
-- NEXT STATEMENT
DELETE FROM sala_routine_weights s
USING routine_weight_correction_plan p
WHERE p.action = 'correct' AND p.week_number IS NULL AND s.id = p.existing_id;

-- NEXT STATEMENT
INSERT INTO sala_routine_weights AS s
  (id, routine_id, routine_day_id, routine_exercise_id, week_number, exercise_name, weight_kg, updated_at)
SELECT gen_random_uuid(), routine_id, routine_day_id, routine_exercise_id, week_number,
       exercise_name, weight_kg, updated_at
FROM routine_weight_correction_plan
WHERE action IN ('insert', 'correct') AND week_number IS NOT NULL
ON CONFLICT (routine_id, routine_day_id, routine_exercise_id, week_number) DO UPDATE
SET exercise_name = excluded.exercise_name, weight_kg = excluded.weight_kg, updated_at = excluded.updated_at
WHERE (s.exercise_name, s.weight_kg, s.updated_at)
  IS DISTINCT FROM (excluded.exercise_name, excluded.weight_kg, excluded.updated_at);

COMMIT;

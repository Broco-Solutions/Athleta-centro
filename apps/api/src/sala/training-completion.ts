type CompletionRoutine = {
  days: readonly {
    exercises: readonly { id: string; exerciseDefinition: { requiresWeight: boolean | null } }[];
    weights: readonly { routineExerciseId: string; weekNumber: number }[];
  }[];
};

/** Each day supplies its persisted, non-null weights, including explicit zero. */
export function hasCompleteTraining(routine: CompletionRoutine): boolean {
  let requiresAnyWeight = false;
  for (const day of routine.days) {
    const slots = new Map<string, Set<number>>();
    for (const weight of day.weights) {
      const weeks = slots.get(weight.routineExerciseId) ?? new Set<number>();
      weeks.add(weight.weekNumber);
      slots.set(weight.routineExerciseId, weeks);
    }
    for (const exercise of day.exercises) {
      const { requiresWeight } = exercise.exerciseDefinition;
      if (requiresWeight === null) return false;
      if (!requiresWeight) continue;
      requiresAnyWeight = true;
      const weeks = slots.get(exercise.id);
      if (!weeks?.has(1) || !weeks.has(2) || !weeks.has(3) || !weeks.has(4)) return false;
    }
  }
  return requiresAnyWeight;
}

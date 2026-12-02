import type { Prisma } from '@prisma/client';
import type { SaveMonthlyTrainingWeightsDto } from '../src/sala/training-record.dto';

/** Synthetic snapshots in the format written by the previous Portal. */
export async function seedMonthlyTrainingWeights(db: Prisma.TransactionClient, personId: string, input: SaveMonthlyTrainingWeightsDto,
  { includeEmptyWeeks = false }: { includeEmptyWeeks?: boolean } = {},
) {
  const day = await db.routineDay.findFirstOrThrow({
    where: { id: input.routineDayId, routineId: input.routineId, routine: { personId } },
    include: { exercises: { orderBy: { position: 'asc' }, include: { exerciseDefinition: true } } },
  });
  for (const week of input.weeks) {
    if (!includeEmptyWeeks && !week.exercises.some(exercise => exercise.weightKg !== null)) continue;
    const weightById = new Map(week.exercises.map(exercise => [exercise.id, exercise.weightKg]));
    await db.salaTrainingRecord.create({
      data: {
        personId, routineId: input.routineId, routineDayId: day.id, month: input.month,
        weekNumber: week.weekNumber, dayName: day.name, dayPosition: day.position,
        exercises: { create: day.exercises.map(exercise => ({
          routineExerciseId: exercise.id, exerciseDefinitionId: exercise.exerciseDefinitionId, exerciseName: exercise.exerciseDefinition.name,
          position: exercise.position, blockPosition: exercise.blockPosition, series: exercise.series, repetitions: exercise.repetitions,
          duration: exercise.duration, load: exercise.load, rest: exercise.rest, notes: exercise.notes,
          weightKg: weightById.get(exercise.id)?.replace(',', '.') ?? null,
        })) },
      },
    });
  }
}

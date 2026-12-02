import { hasCompleteTraining } from './training-completion';

const exercise = (id: string, requiresWeight: boolean | null) => ({ id, exerciseDefinition: { requiresWeight } });
const slots = (routineExerciseId: string) => [1, 2, 3, 4].map(weekNumber => ({ routineExerciseId, weekNumber }));
const first = { exercises: [exercise('a', true), exercise('optional', false)], weights: slots('a') };
const second = { exercises: [exercise('b', true)], weights: slots('b') };

it('requires all four distinct weeks of every required occurrence on its own day', () => {
  expect(hasCompleteTraining({ days: [first, second] })).toBe(true);
  expect(hasCompleteTraining({ days: [first, { ...second, weights: [...slots('b').slice(1), slots('b')[1]!] }] })).toBe(false);
  expect(hasCompleteTraining({ days: [{ ...first, weights: [...first.weights.slice(0, 3), { routineExerciseId: 'a', weekNumber: 5 }] }] })).toBe(false);
  expect(hasCompleteTraining({ days: [{ ...first, weights: [...first.weights, ...second.weights] }, { ...second, weights: [] }] })).toBe(false);
});

it('ignores optional and retired exercises and keeps the existing classification rule', () => {
  expect(hasCompleteTraining({ days: [{ ...first, weights: [...first.weights, ...slots('retired')] }] })).toBe(true);
  expect(hasCompleteTraining({ days: [{ ...first, exercises: [...first.exercises, exercise('added', true)] }] })).toBe(false);
  expect(hasCompleteTraining({ days: [first, { ...second, exercises: [exercise('unknown', null)] }] })).toBe(false);
  expect(hasCompleteTraining({ days: [{ ...first, exercises: [exercise('a', false)] }] })).toBe(false);
  expect(hasCompleteTraining({ days: [] })).toBe(false);
});

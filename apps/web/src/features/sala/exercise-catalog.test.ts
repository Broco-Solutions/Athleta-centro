import { exerciseDefinitionSchema, filterExerciseDefinitions } from './exercise-catalog';

const squat = { id: 'squat', name: 'Sentadilla búlgara', primaryMuscle: 'Cuádriceps', description: 'Fuerza unilateral, estabilidad, piernas, fútbol, hockey.', isActive: true };
const plank = { id: 'plank', name: 'Plancha', isActive: true };
const retired = { ...squat, id: 'retired', isActive: false };

it.each(['sentadilla', 'CUADRICEPS', 'futbol', 'fuerza', 'hockey', 'bulg', 'futbol fuerza', 'sentadilla futbol', '  FÚTBOL   cuádriceps  '])('matches all words across name, muscle and description: %s', search => {
  expect(filterExerciseDefinitions([squat, plank, retired], search)).toEqual([squat]);
});

it.each(['tenis', 'sentadilla tenis', 'futbol plancha'])('excludes exercises missing any search word: %s', search => {
  expect(filterExerciseDefinitions([squat, plank, retired], search)).toEqual([]);
});

it('preserves order and only offers active definitions, including with an empty search', () => {
  expect(filterExerciseDefinitions([plank, retired, squat], '   ')).toEqual([plank, squat]);
  expect(filterExerciseDefinitions([{ ...plank, primaryMuscle: null, description: null }], 'planc')).toHaveLength(1);
});

describe('exercise video validation', () => {
  const exercise = { name: 'Remo', primaryMuscle: '', description: '', requiresWeight: '' };
  const id = 'Ab_cD-12345';

  it('allows exercises without a video', () => {
    expect(exerciseDefinitionSchema.parse(exercise)).toEqual(exercise);
    expect(exerciseDefinitionSchema.parse({ ...exercise, youtubeVideoUrl: '  ' }).youtubeVideoUrl).toBe('');
  });

  it.each([
    `https://www.youtube.com/shorts/${id}`,
    `https://youtube.com/shorts/${id}?si=synthetic`,
    `https://www.youtube.com/watch?v=${id}`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://youtu.be/${id}`,
    `https://youtu.be/${id}?si=synthetic`,
  ])('accepts supported HTTPS video links (%s)', youtubeVideoUrl => {
    expect(exerciseDefinitionSchema.parse({ ...exercise, youtubeVideoUrl: `  ${youtubeVideoUrl}  ` }).youtubeVideoUrl).toBe(youtubeVideoUrl);
  });

  it.each([
    `http://youtu.be/${id}`,
    `https://fake.youtube.com/shorts/${id}`,
    `https://www.youtube.com.example.test/watch?v=${id}`,
    `https://fake.test@youtube.com/watch?v=${id}`,
    `https:///youtu.be/${id}`,
    `https://youtu.be/${id}/extra`,
    `https://youtu.be/../${id}`,
    `https://youtu.be/${id}?si=%bad%`,
    'https://www.youtube.com/@athletacentro',
    'https://www.youtube.com/playlist?list=synthetic',
    'https://www.youtube.com/watch?v=short',
    `<iframe src="https://youtu.be/${id}"></iframe>`,
    '<script>alert(1)</script>',
  ])('rejects malformed or unsupported inputs (%s)', youtubeVideoUrl => {
    const result = exerciseDefinitionSchema.safeParse({ ...exercise, youtubeVideoUrl });
    expect(result.error?.issues[0]).toMatchObject({
      path: ['youtubeVideoUrl'],
      message: 'Ingresá un enlace válido de un video o Short de YouTube.',
    });
  });
});

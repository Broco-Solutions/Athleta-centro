import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import { seedMonthlyTrainingWeights } from './training-record-legacy-fixture';
import { assertIsolatedTestDatabase } from './test-database-safety';
assertIsolatedTestDatabase();
const prisma = new PrismaClient();
async function main(): Promise<void> {
  if (process.argv[2] === 'cleanup') {
    const [id, professorId, planId, exerciseId, dni] = process.argv.slice(3);
    if (!professorId || !exerciseId) throw new Error('Fixture IDs required');
    const person = await prisma.person.findFirst({ where: { lastName: 'TrainingRecordE2E', ...(id ? { id } : { dni: dni ?? '' }) } });
    if (person) {
      const personId = person.id;
      await prisma.salaTrainingRecordExercise.deleteMany({ where: { record: { personId } } });
      await prisma.salaTrainingRecord.deleteMany({ where: { personId } });
      await prisma.salaRoutineWeight.deleteMany({ where: { day: { routine: { personId } } } });
      await prisma.routine.deleteMany({ where: { personId } });
      await prisma.paperHealthDeclaration.deleteMany({ where: { personId } });
      await prisma.session.deleteMany({ where: { personId } });
      await prisma.portalCredential.deleteMany({ where: { personId } });
      await prisma.salaParticipation.deleteMany({ where: { personId } });
      await prisma.onlineStudent.deleteMany({ where: { personId } });
      await prisma.person.delete({ where: { id: personId } });
    }
    await prisma.exerciseDefinition.delete({ where: { id: exerciseId } });
    if (planId) await prisma.salaPlan.delete({ where: { id: planId } });
    await prisma.session.deleteMany({ where: { internalUserId: professorId } });
    await prisma.internalCredential.deleteMany({ where: { internalUserId: professorId } });
    await prisma.internalUserRole.deleteMany({ where: { internalUserId: professorId } });
    await prisma.internalUser.delete({ where: { id: professorId } });
    return;
  }
  const suffix = randomUUID();
  const email = `${suffix}@training.test`;
  const dni = String(Math.floor(10000000 + Math.random() * 80000000));
  const professor = await prisma.internalUser.create({ data: { firstName: 'Profesor', lastName: 'TrainingRecordE2E', email, normalizedEmail: email, roles: { create: { role: 'PROFESSOR' } }, credential: { create: { passwordHash: await argon2.hash('Synthetic-test-password1!'), mustChangePassword: false } } } });
  const video = process.argv[2] === 'video';
  const exercise = await prisma.exerciseDefinition.create({ data: {
    name: video ? 'Sentadilla unilateral con apoyo y descenso controlado' : `Press sintético ${suffix}`,
    ...(video ? { youtubeVideoUrl: 'https://www.youtube.com/watch?v=Ab_cD-12345' } : {}),
  } });
  if (process.argv[2] === 'online') {
    process.stdout.write(JSON.stringify({ personId: '', professorId: professor.id, planId: '', exerciseId: exercise.id, exerciseName: exercise.name, dni, email }));
    return;
  }
  const plan = await prisma.salaPlan.create({ data: { name: `TrainingRecordE2E ${suffix}`, monthlyAmount: 1000, weeklySessions: 2 } });
  const person = await prisma.person.create({ data: { firstName: 'Alumno', lastName: 'TrainingRecordE2E', dni, normalizedDni: dni, phone: '0000000000', birthDate: new Date('1990-01-01'), portalCredential: { create: { pinHash: await argon2.hash('1111'), mustChangePin: false } }, salaParticipations: { create: { mainProfessorId: professor.id, planId: plan.id, startDate: new Date('2020-01-01') } } }, include: { salaParticipations: true } });
  const signed = new Date(); signed.setUTCDate(signed.getUTCDate() - 1);
  const validUntil = new Date(signed); validUntil.setUTCFullYear(validUntil.getUTCFullYear() + 1);
  await prisma.paperHealthDeclaration.create({ data: { personId: person.id, signedOn: signed, validUntil, registeredBy: professor.id } });
  const grouped = process.argv[2] === 'grouped';
  const initial = await prisma.routine.create({ include: { days: { include: { exercises: true } } }, data: { effectiveFrom: new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())}T00:00:00Z`), personId: person.id, salaParticipationId: person.salaParticipations[0]!.id, status: 'ACTIVE', version: 1, createdAt: new Date(), days: { create: [{ position: 1, name: 'Fuerza', exercises: { create: [{ position: 1, exerciseDefinitionId: exercise.id, series: '3', repetitions: '10', load: grouped ? '30' : '30 kg', ...(grouped ? { blockPosition: 1 } : {}) }, { position: 2, exerciseDefinitionId: exercise.id, duration: grouped ? '30' : '30 s', load: grouped ? null : 'Banda roja', ...(grouped ? { blockPosition: 1, series: '3' } : {}) }] } }, { position: 2, name: 'Movilidad', exercises: { create: [{ position: 1, exerciseDefinitionId: exercise.id, series: '2', repetitions: '8' }] } }] } } });
  if (process.argv[2] === 'legacy') {
    const day = initial.days.find(entry => entry.position === 1)!;
    await seedMonthlyTrainingWeights(prisma, person.id, {
      routineId: initial.id, routineDayId: day.id, month: initial.effectiveFrom.toISOString().slice(0, 7),
      weeks: [{ weekNumber: 1, exercises: [{ id: day.exercises.find(entry => entry.position === 1)!.id, weightKg: '27.5' }] }],
    });
  }
  if (process.argv[2] === 'history') {
    await prisma.routine.updateMany({ where: { personId: person.id }, data: { status: 'HISTORICAL', effectiveFrom: new Date('2026-10-01T00:00:00Z'), createdAt: new Date('2026-10-01T12:00:00Z') } });
    for (const [version, createdOn] of [[2, '2026-12-01'], [3, '2026-12-15']] as const) {
      const routine = await prisma.routine.create({ include: { days: { include: { exercises: true } } }, data: { effectiveFrom: new Date(`${createdOn}T00:00:00Z`), personId: person.id, salaParticipationId: person.salaParticipations[0]!.id, version, status: version === 3 ? 'ACTIVE' : 'HISTORICAL', createdAt: new Date(`${createdOn}T12:00:00Z`), days: { create: { position: 1, name: `Versión ${version}`, exercises: { create: { position: 1, exerciseDefinitionId: exercise.id, series: String(version), repetitions: '12', notes: `Prescripción ${version}` } } } } } });
      const day = routine.days[0]!;
      await prisma.salaRoutineWeight.create({ data: {
        routineId: routine.id, routineDayId: day.id, routineExerciseId: day.exercises[0]!.id,
        exerciseName: exercise.name, weekNumber: 4, weightKg: version === 2 ? '35' : '25',
      } });
    }
  }
  process.stdout.write(JSON.stringify({ personId: person.id, professorId: professor.id, planId: plan.id, exerciseId: exercise.id, exerciseName: exercise.name, dni, email }));
}
void main().finally(() => prisma.$disconnect());

import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import { routineWeightBackfill } from './routine-weights-migration';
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
  const exercise = await prisma.exerciseDefinition.create({ data: { name: `Press sintético ${suffix}` } });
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
  const routine = await prisma.routine.create({ data: { effectiveFrom: new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())}T00:00:00Z`), personId: person.id, salaParticipationId: person.salaParticipations[0]!.id, status: 'ACTIVE', version: 1, createdAt: new Date(), days: { create: [{ position: 1, name: 'Fuerza', exercises: { create: [{ position: 1, exerciseDefinitionId: exercise.id, series: '3', repetitions: '10', load: grouped ? '30' : '30 kg', ...(grouped ? { blockPosition: 1 } : {}) }, { position: 2, exerciseDefinitionId: exercise.id, duration: grouped ? '30' : '30 s', load: grouped ? null : 'Banda roja', ...(grouped ? { blockPosition: 1, series: '3' } : {}) }] } }, { position: 2, name: 'Movilidad', exercises: { create: [{ position: 1, exerciseDefinitionId: exercise.id, series: '2', repetitions: '8' }] } }] } }, include: { days: { orderBy: { position: 'asc' }, include: { exercises: { orderBy: { position: 'asc' } } } } } });
  const variant = process.argv[2];
  if (variant === 'rollover' || variant === 'partial-one' || variant === 'partial-two') {
    const assigned = new Date('2026-11-17T00:00:00Z');
    await prisma.routine.update({ where: { id: routine.id }, data: { effectiveFrom: assigned, createdAt: assigned } });
    const day = routine.days[0]!;
    const november = variant === 'rollover' ? ['20', '22', '24', null]
      : ['35', null, variant === 'partial-two' ? '36' : null, null];
    const december = [variant === 'rollover' ? '26' : null, null, null, null];
    for (const [month, weights] of [['2026-11', november], ['2026-12', december]] as const) {
      await seedMonthlyTrainingWeights(prisma, person.id, {
        routineId: routine.id, routineDayId: day.id, month,
        weeks: weights.map((weightKg, index) => ({
          weekNumber: index + 1, exercises: [{ id: day.exercises[0]!.id, weightKg }],
        })),
      }, { includeEmptyWeeks: true });
    }
    await prisma.$executeRawUnsafe(routineWeightBackfill);
  }
  if (process.argv[2] === 'history') {
    await prisma.routine.updateMany({ where: { personId: person.id }, data: { status: 'HISTORICAL', effectiveFrom: new Date('2026-10-01T00:00:00Z'), createdAt: new Date('2026-10-01T12:00:00Z') } });
    for (const [version, createdOn] of [[2, '2026-11-15'], [3, '2026-12-01']] as const) {
      const versionRoutine = await prisma.routine.create({ data: { effectiveFrom: new Date(`${createdOn}T00:00:00Z`), personId: person.id, salaParticipationId: person.salaParticipations[0]!.id, version, status: version === 3 ? 'ACTIVE' : 'HISTORICAL', createdAt: new Date(`${createdOn}T12:00:00Z`), days: { create: { position: 1, name: `Versión ${version}`, exercises: { create: { position: 1, exerciseDefinitionId: exercise.id, series: String(version), repetitions: '12', notes: `Prescripción ${version}` } } } } }, include: { days: { orderBy: { position: 'asc' }, include: { exercises: { orderBy: { position: 'asc' } } } } } });
      if (version === 2) await seedMonthlyTrainingWeights(prisma, person.id, {
        routineId: versionRoutine.id, routineDayId: versionRoutine.days[0]!.id, month: '2026-11',
        weeks: [{ weekNumber: 4, exercises: [{ id: versionRoutine.days[0]!.exercises[0]!.id, weightKg: '35' }] }],
      });
    }
    await seedMonthlyTrainingWeights(prisma, person.id, {
      routineId: routine.id, routineDayId: routine.days[0]!.id, month: '2026-11',
      weeks: [{ weekNumber: 4, exercises: [{ id: routine.days[0]!.exercises[0]!.id, weightKg: '25' }] }],
    });
    await prisma.$executeRawUnsafe(routineWeightBackfill);
  }
  process.stdout.write(JSON.stringify({ personId: person.id, professorId: professor.id, planId: plan.id, exerciseId: exercise.id, exerciseName: exercise.name, dni, email }));
}
void main().finally(() => prisma.$disconnect());

import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Role, Prisma, PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { InternalUserService } from '../src/team/internal-user.service';
import { SalaService } from '../src/sala/sala.service';
import { TrainingRecordService, trainingOperationalDate } from '../src/sala/training-record.service';
import { HealthDeclarationService } from '../src/sala/health-declaration/health-declaration.service';
import { seedMonthlyTrainingWeights } from '../scripts/training-record-legacy-fixture';
import { previousRoutineWeightMigration, routineWeightCandidates, routineWeightMigration, routineWeightStatements } from '../scripts/routine-weights-migration';
import type { CreateTrainingRecordDto, SaveMonthlyTrainingWeightsDto } from '../src/sala/training-record.dto';
import { AuthService } from '../src/auth/auth.service';
import { PortalService } from '../src/portal/portal.service';

describe('Sala training history (isolated PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let sala: SalaService;
  let training: TrainingRecordService;
  const people: string[] = [], users: string[] = [], plans: string[] = [], definitions: string[] = [];
  beforeAll(async () => {
    app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.setGlobalPrefix('api'); await app.init();
    prisma = app.get(PrismaService); sala = app.get(SalaService); training = app.get(TrainingRecordService);
  });
  beforeEach(() => {
    jest.spyOn(training as unknown as { today(): string }, 'today').mockReturnValue('2026-10-26');
    jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-26');
    jest.spyOn(app.get(PortalService) as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-26');
  });
  const freezeOperationalDate = () => jest.useFakeTimers({ now: new Date('2026-10-26T15:00:00Z'), doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  afterEach(async () => {
    jest.useRealTimers();
    // Only this suite's synthetic owners; dependent records are removed first.
    await prisma.salaTrainingRecordExercise.deleteMany({ where: { record: { personId: { in: people } } } });
    await prisma.salaTrainingRecord.deleteMany({ where: { personId: { in: people } } });
    await prisma.salaRoutineWeight.deleteMany({ where: { day: { routine: { personId: { in: people } } } } });
    await prisma.routine.deleteMany({ where: { personId: { in: people } } });
    await prisma.onlineStudent.deleteMany({ where: { personId: { in: people } } });
    await prisma.session.deleteMany({ where: { OR: [{ personId: { in: people } }, { internalUserId: { in: users } }] } });
    await prisma.salaCharge.deleteMany({ where: { personId: { in: people } } });
    await prisma.salaParticipation.deleteMany({ where: { personId: { in: people } } });
    await prisma.paperHealthDeclaration.deleteMany({ where: { personId: { in: people } } });
    await prisma.portalCredential.deleteMany({ where: { personId: { in: people } } });
    await prisma.person.deleteMany({ where: { id: { in: people } } });
    await prisma.exerciseDefinition.deleteMany({ where: { id: { in: definitions } } });
    await prisma.salaPlan.deleteMany({ where: { id: { in: plans } } });
    await prisma.internalCredential.deleteMany({ where: { internalUserId: { in: users } } });
    await prisma.internalUserRole.deleteMany({ where: { internalUserId: { in: users } } });
    await prisma.internalUser.deleteMany({ where: { id: { in: users } } });
    people.length = users.length = plans.length = definitions.length = 0;
  });
  afterAll(async () => { jest.restoreAllMocks(); await app.close(); });

  it('prepends a warm-up in place and preserves monthly records through modality changes', async () => {
    const f = await fixture();
    const actor = { id: f.user.id, roles: [Role.PROFESSOR] };
    const previous = await seedHistory(f.person.id, monthly(f));
    await correctRoutineWeights();
    const day = f.routine.days[0]!;
    const warmup = await sala.createExerciseDefinition({ name: `Movilidad ${f.person.id}`, requiresWeight: false });
    definitions.push(warmup.id);
    const entry = { exerciseDefinitionId: warmup.id, blockPosition: 0, series: '2', duration: '45' };
    const originalExercises = day.exercises.map(exercise => ({ id: exercise.id }));
    await sala.updateActiveRoutineExercises(f.routine.id, { days: [
      { id: day.id, exercises: [entry, ...originalExercises] },
      { name: 'Otro día', exercises: [entry, { exerciseDefinitionId: f.a.id, blockPosition: 1, series: '3' }] },
    ] }, actor);
    const next = (await sala.listRoutines(f.person.id, actor))[0]!;
    expect(next).toMatchObject({ id: f.routine.id, version: f.routine.version, status: 'ACTIVE' });
    expect(next.days[0]!.exercises.slice(1).map(exercise => exercise.id)).toEqual(originalExercises.map(exercise => exercise.id));
    expect(next.days.map(day => day.exercises[0]!.blockPosition)).toEqual([0, 0]);
    expect(next.days[0]!.exercises[0]!.id).not.toBe(next.days[1]!.exercises[0]!.id);

    const online = await sala.changeStudentModality(f.person.id, { sourceId: f.participation.id, modality: 'ONLINE' }, actor);
    const portalContext = await request(app.getHttpServer()).get('/api/portal/sala/training-context').set('Cookie', f.cookie).expect(200);
    expect(portalContext.body.data.routine).toMatchObject({ id: f.routine.id, days: [{ id: day.id, exercises: [expect.objectContaining({ blockPosition: 0, lastWeightKg: null }), expect.objectContaining({ id: day.exercises[0]!.id }), expect.anything(), expect.anything()] }, expect.anything()] });
    expect(await training.listMonth(f.person.id, '2026-10')).toEqual(previous);
    await sala.changeStudentModality(f.person.id, { sourceId: online.sourceId, modality: 'IN_PERSON', planId: f.participation.planId }, actor);
    expect(await training.listMonth(f.person.id, '2026-10')).toEqual(previous);
    expect((await training.routineWeights(f.person.id, f.routine.id, day.id))[1]?.weights[0]).toBe('32.5');
    expect(await prisma.routine.count({ where: { personId: f.person.id } })).toBe(1);
    const change = { id: day.exercises[0]!.id, weekNumber: 1, weightKg: '35', previousWeightKg: '32.5' };
    const updated = await training.saveRoutineWeights(f.person.id, f.routine.id, day.id, { changes: [change] });
    expect(updated.find(row => row.id === change.id)?.weights[0]).toBe('35');
    expect(updated.find(row => row.id === next.days[0]!.exercises[0]!.id)?.weights).toEqual([null, null, null, null]);
    expect(await training.listMonth(f.person.id, '2026-10')).toEqual(previous);
  });

  it('appends multiple days atomically without replacing identities, versions or training snapshots', async () => {
    const f = await fixture();
    jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-26');
    const before = await seedHistory(f.person.id, monthly(f));
    const kept = f.routine.days.map(day => ({ id: day.id, exercises: day.exercises.map(e => ({ id: e.id })) }));
    const newDays = [2, 3].map(n => ({ name: `Día ${n}`, exercises: [1, 2].map(blockPosition => ({ exerciseDefinitionId: f.a.id, blockPosition, series: '3', repetitions: '8' })) }));
    const persisted = () => prisma.routine.findUniqueOrThrow({ where: { id: f.routine.id }, include: { days: { orderBy: { position: 'asc' }, include: { exercises: { orderBy: { position: 'asc' } } } } } });
    const original = await persisted();
    await expect(sala.updateActiveRoutineExercises(f.routine.id, { days: [...kept, newDays[0]!, { name: 'Inválido', exercises: [{ exerciseDefinitionId: randomUUID() }] }] })).rejects.toThrow();
    expect(await persisted()).toEqual(original);
    for (const days of [[...kept, ...kept], newDays, [...kept, { name: 'Vacío', exercises: [] }], [...kept, { name: 'Ajeno', exercises: [{ id: f.routine.days[0]!.exercises[0]!.id }] }]]) {
      await expect(sala.updateActiveRoutineExercises(f.routine.id, { days })).rejects.toThrow();
      expect(await persisted()).toEqual(original);
    }
    await sala.updateActiveRoutineExercises(f.routine.id, { days: [...kept, ...newDays] });
    const updated = await persisted();
    expect(updated).toMatchObject({ id: original.id, version: original.version, effectiveFrom: original.effectiveFrom });
    expect(updated.days[0]).toEqual(original.days[0]);
    expect(updated.days.map(day => day.position)).toEqual([1, 2, 3]);
    expect(updated.days.slice(1).map(day => day.exercises.map(e => e.blockPosition))).toEqual([[1, 2], [1, 2]]);
    expect(new Set(updated.days.flatMap(day => day.exercises.map(e => e.id))).size).toBe(updated.days.flatMap(day => day.exercises).length);
    expect(await training.listMonth(f.person.id, '2026-10')).toEqual(before);
    expect((await training.context(f.person.id)).routine?.days).toHaveLength(3);
    expect(await prisma.routine.count({ where: { personId: f.person.id } })).toBe(1);
  });

  it('keeps an edited routine active and its weights correctable after the review date', async () => {
    const f = await fixture();
    const saved = (await seedHistory(f.person.id, monthly(f)))[0]!;
    const day = f.routine.days[0]!;
    const edits = { days: [
      { id: day.id, exercises: day.exercises.map(e => ({ id: e.id, series: '4' })) },
      { name: 'Segundo día', exercises: [{ exerciseDefinitionId: f.b.id, blockPosition: 1, series: '3' }] },
    ] };
    await sala.updateActiveRoutineExercises(f.routine.id, edits);
    const schedule = jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-11-15');
    const trainingDate = jest.spyOn(training as unknown as { today(): string }, 'today').mockReturnValue('2026-11-15');
    expect((await training.context(f.person.id)).routine?.id).toBe(f.routine.id);
    const stored = await prisma.routine.findUniqueOrThrow({ where: { id: f.routine.id }, include: { days: { include: { exercises: true } } } });
    const student = async () => (await sala.listStudents()).find(row => row.id === f.person.id);
    expect(await student()).toMatchObject({ routineStatus: 'ACTIVE', routineChangeInDays: 1 });
    schedule.mockReturnValue('2026-11-16');
    trainingDate.mockReturnValue('2026-11-16');
    expect(await training.context(f.person.id)).toMatchObject({ routine: { id: f.routine.id }, routines: [{ id: f.routine.id, status: 'ACTIVE', effectiveUntil: null }] });
    expect(await student()).toMatchObject({ routineStatus: 'ACTIVE', routineChangeInDays: 0 });
    expect((await sala.listRoutines(f.person.id))[0]).toMatchObject({ status: 'ACTIVE', effectiveUntil: null, hasTrainingRecords: true });
    expect(await prisma.routine.findUniqueOrThrow({ where: { id: f.routine.id }, include: { days: { include: { exercises: true } } } })).toEqual(stored);
    expect(await training.detail(f.person.id, saved.id)).toEqual(saved);
    const corrected = await training.correct(f.person.id, saved.id, { exercises: saved.exercises.map((e: { id: string }) => ({ id: e.id, weightKg: '42' })) });
    expect(corrected).toMatchObject({ id: saved.id, routineId: f.routine.id, month: '2026-10', weekNumber: 1 });
    expect(corrected.exercises[0]).toMatchObject({ ...saved.exercises[0], weightKg: '42' });
    schedule.mockReturnValue('2026-12-01');
    trainingDate.mockReturnValue('2026-12-01');
    await sala.updateActiveRoutineExercises(f.routine.id, { days: [
      ...stored.days.map(item => ({ id: item.id, exercises: item.exercises.map(exercise => ({ id: exercise.id })) })),
    ] });
    await saveWeights(f, [{ id: day.exercises[0]!.id, previousWeightKg: null, weightKg: '46', weekNumber: 1 }]).expect(200);
    expect(await student()).toMatchObject({ routineStatus: 'ACTIVE', routineChangeInDays: 0 });
    const next = await sala.duplicateRoutine(f.routine.id, '2026-12-01');
    expect((await training.context(f.person.id)).routine?.id).toBe(next.id);
    const history = await sala.listRoutines(f.person.id);
    expect(history[0]).toMatchObject({ version: f.routine.version + 1, effectiveUntil: null });
    expect(history[1]).toMatchObject({ id: f.routine.id, status: 'HISTORICAL', effectiveUntil: '2026-12-01' });
    expect(await student()).toMatchObject({ routineChangeInDays: null, routineTrainingComplete: false });
  });

  it('completes only classified current occurrences with four non-null monthly slots, without ending the routine', async () => {
    const f = await fixture();
    const active = async () => (await sala.listStudents()).find(row => row.id === f.person.id);
    const first = f.routine.days[0]!;
    const preserved = { id: first.id, exercises: first.exercises.map(e => ({ id: e.id })) };
    await sala.updateExerciseDefinition(f.a.id, { name: f.a.name, requiresWeight: true });
    await sala.updateActiveRoutineExercises(f.routine.id, { days: [
      preserved, { name: 'Otro día', exercises: [{ exerciseDefinitionId: f.a.id }] },
    ] });
    const second = (await sala.listRoutines(f.person.id))[0]!.days[1]!;
    const saveSlots = (day: typeof first, month: string, count: number, omitLastRequired = false) =>
      saveMonth(f, {
        routineId: f.routine.id, routineDayId: day.id, month,
        weeks: Array.from({ length: 4 }, (_, i) => ({
          weekNumber: i + 1,
          exercises: day.exercises.map((e, j) => ({
            id: e.id,
            weightKg: i < count && e.exerciseDefinitionId === f.a.id && !(omitLastRequired && i === count - 1 && j === 2) ? '0' : null,
          })),
        })),
      }).expect(200);
    // Four operational slots cannot contribute to the monthly notice.
    await training.saveRoutineWeights(f.person.id, f.routine.id, first.id, {
      changes: first.exercises.flatMap(exercise => [1, 2, 3, 4].map(weekNumber => ({
        id: exercise.id, weekNumber, weightKg: '99', previousWeightKg: null,
      }))),
    });
    await saveSlots(first, '2026-10', 2);
    await saveSlots(first, '2026-11', 2, true);
    await saveSlots(second, '2026-10', 4);
    expect(await active()).toMatchObject({ routineTrainingComplete: false });
    await sala.updateExerciseDefinition(f.b.id, { name: f.b.name, requiresWeight: false });
    expect(await active()).toMatchObject({ routineTrainingComplete: false });
    await saveSlots(first, '2026-11', 2);
    expect(await active()).toMatchObject({ routineStatus: 'ACTIVE', routineChangeInDays: null, routineTrainingComplete: true });

    const secondDay = { id: second.id, exercises: second.exercises.map(e => ({ id: e.id })) };
    await sala.updateActiveRoutineExercises(f.routine.id, { days: [
      preserved, { ...secondDay, exercises: [...secondDay.exercises, { exerciseDefinitionId: f.a.id }] },
    ] });
    expect(await active()).toMatchObject({ routineTrainingComplete: false });
    const afterEdit = (await sala.listRoutines(f.person.id))[0]!.days[1]!;
    await saveSlots(afterEdit, '2026-10', 4);
    expect(await active()).toMatchObject({ routineTrainingComplete: true });
    const weights = await training.listMonth(f.person.id, '2026-10');
    await sala.updateActiveRoutineExercises(f.routine.id, { days: [preserved, secondDay] });
    expect(await active()).toMatchObject({ routineTrainingComplete: true });
    expect(await training.listMonth(f.person.id, '2026-10')).toEqual(weights);

    const next = await sala.duplicateRoutine(f.routine.id, '2026-11-01');
    expect(await active()).toMatchObject({ routineStatus: 'ACTIVE', routineTrainingComplete: false });
    expect((await training.context(f.person.id)).routine?.id).toBe(f.routine.id);
    jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-11-01');
    jest.spyOn(training as unknown as { today(): string }, 'today').mockReturnValue('2026-11-01');
    expect((await training.context(f.person.id)).routine?.id).toBe(next.id);
    expect(await active()).toMatchObject({ routineStatus: 'ACTIVE', routineChangeInDays: null, routineTrainingComplete: false });
    expect(await training.listMonth(f.person.id, '2026-10')).toEqual(weights);
  });

  it.each([false, true])('removes the current routine preserving history and a future assignment: %s', async withFuture => {
    const f = await fixture();
    const other = await fixture();
    jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-26');
    await seedHistory(f.person.id, monthly(f));
    const current = await sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-10-26', days: [{ name: 'Actual', exercises: [{ exerciseDefinitionId: f.a.id }] }] });
    await seedHistory(f.person.id, { routineId: current.id, routineDayId: current.days[0]!.id, month: '2026-10', weeks: Array.from({ length: 4 }, (_, i) => ({ weekNumber: i + 1, exercises: [{ id: current.days[0]!.exercises[0]!.id, weightKg: i === 0 ? '31' : null }] })) });
    const weights = await training.listMonth(f.person.id, '2026-10');
    const future = withFuture ? await sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-12-01', days: [{ exercises: [{ exerciseDefinitionId: f.b.id }] }] }) : null;
    const futureBefore = future ? await prisma.routine.findUniqueOrThrow({ where: { id: future.id }, include: { days: { include: { exercises: true } } } }) : null;
    const otherBefore = await prisma.routine.findMany({ where: { personId: other.person.id } });
    const content = await prisma.routineDay.findMany({ where: { routineId: current.id }, include: { exercises: true } });
    // Freeze only Date; PostgreSQL and HTTP keep real timers.
    freezeOperationalDate();
    try {
      if (future) await expect(sala.removeActiveRoutine(future.id)).rejects.toThrow();
      const results = await Promise.allSettled([sala.removeActiveRoutine(current.id), sala.removeActiveRoutine(current.id)]);
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
      expect((await training.context(f.person.id)).routine).toBeNull();
      expect((await sala.listStudents()).find(s => s.id === f.person.id)?.routineStatus).toBe('MISSING');
      expect((await sala.dashboard('2026-10-26')).withoutRoutine.personIds).toContain(f.person.id);
      expect((await sala.listRoutines(f.person.id)).find(r => r.id === current.id)).toMatchObject({ status: 'HISTORICAL', effectiveUntil: '2026-10-26' });
      expect(await prisma.routineDay.findMany({ where: { routineId: current.id }, include: { exercises: true } })).toEqual(content);
      expect(await training.listMonth(f.person.id, '2026-10')).toEqual(weights);
      await expect(sala.removeActiveRoutine(f.routine.id)).rejects.toThrow();
      if (future) {
        expect(await prisma.routine.findUniqueOrThrow({ where: { id: future.id }, include: { days: { include: { exercises: true } } } })).toEqual(futureBefore);
        expect((await sala.listRoutines(f.person.id)).find(r => r.id === future.id)).toMatchObject({ status: 'SCHEDULED', effectiveFrom: '2026-12-01' });
        jest.spyOn(training as unknown as { today(): string }, 'today').mockReturnValue('2026-12-01');
        expect((await training.context(f.person.id)).routine?.id).toBe(future.id);
        jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-12-01');
        expect((await sala.listStudents()).find(s => s.id === f.person.id)?.routineStatus).toBe('ACTIVE');
        jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-26');
        jest.spyOn(training as unknown as { today(): string }, 'today').mockReturnValue('2026-10-26');
        await sala.cancelScheduledRoutine(future.id);
        expect((await training.context(f.person.id)).routine).toBeNull();
        jest.spyOn(training as unknown as { today(): string }, 'today').mockReturnValue('2026-12-01');
        expect((await training.context(f.person.id)).routine).toBeNull();
      }
      expect(await prisma.routine.findMany({ where: { personId: other.person.id } })).toEqual(otherBefore);
      expect(await training.listMonth(f.person.id, '2026-10')).toEqual(weights);
    } finally {
      jest.useRealTimers();
      jest.spyOn(training as unknown as { today(): string }, 'today').mockReturnValue('2026-10-26');
    }
  });

  it('edits current occurrences with a scheduled successor, preserving monthly identities and retired snapshots', async () => {
    const f = await fixture();
    jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-26');
    const before = await seedHistory(f.person.id, monthly(f));
    const future = await sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-11-15', days: [{ exercises: [{ exerciseDefinitionId: f.b.id }] }] });
    const day = f.routine.days[0]!;
    const retained = day.exercises[0]!;
    const retired = day.exercises[1]!;
    const futureBefore = await prisma.routine.findUnique({ where: { id: future.id }, include: { days: { include: { exercises: true } } } });
    const input = { days: [{ id: day.id, exercises: [{ id: retained.id }, { exerciseDefinitionId: f.b.id, repetitions: '12' }] }] };
    await sala.updateActiveRoutineExercises(f.routine.id, input);
    const updated = (await sala.listRoutines(f.person.id)).find(r => r.id === f.routine.id)!;
    expect(updated).toMatchObject({ version: f.routine.version, effectiveFrom: '2026-10-19' });
    expect(updated.days[0]!.id).toBe(day.id);
    expect(updated.days[0]!.exercises[0]!.id).toBe(retained.id);
    expect(updated.days[0]!.exercises[0]!.load).toBe(retained.load);
    const added = updated.days[0]!.exercises[1]!;
    expect(added.id).not.toBe(retired.id);
    expect(await prisma.routine.count({ where: { personId: f.person.id } })).toBe(2);
    expect(await prisma.routine.findUnique({ where: { id: future.id }, include: { days: { include: { exercises: true } } } })).toEqual(futureBefore);
    expect(await training.listMonth(f.person.id, '2026-10')).toEqual(before);
    await correctRoutineWeights();
    const dayWeights = () => training.routineWeights(f.person.id, f.routine.id, day.id);
    expect((await dayWeights()).find(row => row.id === retired.id)).toMatchObject({ retired: true, weights: ['22', null, null, null] });
    expect((await dayWeights()).find(row => row.id === retained.id)?.weights[0]).toBe('32.5');
    expect((await dayWeights()).find(row => row.id === added.id)?.weights).toEqual([null, null, null, null]);
    await training.saveRoutineWeights(f.person.id, f.routine.id, day.id, { changes: [{ id: added.id, weekNumber: 1, previousWeightKg: null, weightKg: '25' }] });
    expect((await dayWeights()).find(row => row.id === added.id)?.weights[0]).toBe('25');
    await expect(training.saveRoutineWeights(f.person.id, f.routine.id, day.id, { changes: [{ id: retired.id, weekNumber: 1, previousWeightKg: '0', weightKg: '25' }] })).rejects.toMatchObject({ response: { code: 'TRAINING_EXERCISES_INVALID' } });
    expect(await training.listMonth(f.person.id, '2026-10')).toEqual(before);
    const snapshot = await prisma.routineExercise.findMany({ where: { routineDayId: day.id } });
    await expect(sala.updateActiveRoutineExercises(f.routine.id, { days: [{ id: day.id, exercises: [{ id: retained.id }, { id: future.days[0]!.exercises[0]!.id }] }] })).rejects.toMatchObject({ response: { code: 'SALA_ROUTINE_EXERCISES_INVALID' } });
    expect(await prisma.routineExercise.findMany({ where: { routineDayId: day.id } })).toEqual(snapshot);
  });
  it('updates and cancels future assignments without consuming versions or deleting weights', async () => {
    const f = await fixture();
    jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-26');
    const future = await sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-11-15', days: [{ exercises: [{ exerciseDefinitionId: f.b.id }] }] });
    await sala.updateScheduledRoutine(future.id, { effectiveFrom: '2026-11-16' });
    expect((await sala.listRoutines(f.person.id)).find(r => r.id === future.id)).toMatchObject({ version: future.version, effectiveFrom: '2026-11-16' });
    freezeOperationalDate();
    await sala.cancelScheduledRoutine(future.id);
    jest.useRealTimers();
    expect((await training.context(f.person.id)).routine?.id).toBe(f.routine.id);
    expect((await sala.listRoutines(f.person.id)).find(r => r.id === f.routine.id)?.effectiveUntil).toBeNull();
    expect(await prisma.routine.findUnique({ where: { id: future.id } })).toMatchObject({ cancelledAt: expect.any(Date), version: future.version });
    const replacement = await sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-10-26', days: [{ exercises: [{ exerciseDefinitionId: f.b.id }] }] });
    expect(replacement.version).toBe(future.version + 1);
    await expect(sala.updateActiveRoutineExercises(f.routine.id, { days: [] })).rejects.toMatchObject({ response: { code: 'SALA_ROUTINE_NOT_ACTIVE' } });
  });

  it('serializes simultaneous edits and routine weight saves without dropping snapshots', async () => {
    const f = await fixture();
    jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-26');
    await seedHistory(f.person.id, monthly(f));
    const day = f.routine.days[0]!;
    const before = await training.listMonth(f.person.id, '2026-10');
    const edit = { days: [{ id: day.id, exercises: day.exercises.slice(0,1).map(e => ({ id: e.id })) }] };
    const results = await Promise.allSettled([
      sala.updateActiveRoutineExercises(f.routine.id, edit), sala.updateActiveRoutineExercises(f.routine.id, edit),
      training.saveRoutineWeights(f.person.id, f.routine.id, day.id, { changes: [{ id: day.exercises[0]!.id, weekNumber: 1, weightKg: '20', previousWeightKg: null }] }),
    ]);
    expect(results.every(r => r.status === 'fulfilled')).toBe(true);
    expect(await training.listMonth(f.person.id, '2026-10')).toEqual(before);
    expect(await prisma.routineExercise.count({ where: { routineDayId: day.id } })).toBe(1);
    await sala.updateActiveRoutineExercises(f.routine.id, { days: [{ id: day.id, exercises: [] }] });
    expect((await training.context(f.person.id)).routine!.days[0]!.exercises).toEqual([]);
    expect(await training.listMonth(f.person.id, '2026-10')).toEqual(before);
  });
  it('validates IDs, immutable fields and management permission at the HTTP boundary', async () => {
    const f = await fixture();
    jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-26');
    const cookie = await internal(Role.PROFESSOR);
    const session = await request(app.getHttpServer()).get('/api/auth/session').set('Cookie', cookie).expect(200);
    const csrf = session.body.data.csrfToken;
    const path = '/api/sala/routines/' + f.routine.id + '/active-exercises';
    const body = { days: [{ id: f.routine.days[0]!.id, exercises: [{ id: f.routine.days[0]!.exercises[0]!.id }] }] };
    await request(app.getHttpServer()).patch(path).set('Cookie', cookie).set('x-csrf-token', csrf).send({ ...body, version: 99 }).expect(400);
    await request(app.getHttpServer()).patch(path).set('Cookie', cookie).set('x-csrf-token', csrf).send(body).expect(200);
    const day = body.days[0]!;
    await request(app.getHttpServer()).patch(path).set('Cookie', cookie).set('x-csrf-token', csrf)
      .send({ days: [{ ...day, name: 'Editada', exercises: [{ ...day.exercises[0], repetitions: '12', rest: '50 s' }] }] }).expect(200);
    await request(app.getHttpServer()).patch(path).set('Cookie', cookie).set('x-csrf-token', csrf)
      .send({ days: [{ ...day, exercises: [{ ...day.exercises[0], exerciseDefinitionId: f.b.id }] }] }).expect(400);
    await request(app.getHttpServer()).patch(path).set('Cookie', cookie).set('x-csrf-token', csrf)
      .send({ days: [{ ...day, exercises: [{ ...day.exercises[0], notes: 'x'.repeat(501) }] }] }).expect(400);

    const denied = await internal(Role.KINESIOLOGIST);
    const deniedSession = await request(app.getHttpServer()).get('/api/auth/session').set('Cookie', denied).expect(200);
    await request(app.getHttpServer()).patch(path).set('Cookie', denied).set('x-csrf-token', deniedSession.body.data.csrfToken).send(body).expect(403);
    const removePath = '/api/sala/routines/' + f.routine.id + '/remove';
    await request(app.getHttpServer()).post(removePath).set('Cookie', denied).set('x-csrf-token', deniedSession.body.data.csrfToken).expect(403);
    expect((await prisma.routine.findUniqueOrThrow({ where: { id: f.routine.id } })).cancelledAt).toBeNull();
    await request(app.getHttpServer()).post('/api/sala/routines/not-a-uuid/remove').set('Cookie', cookie).set('x-csrf-token', csrf).expect(400);
    await request(app.getHttpServer()).post(removePath).set('Cookie', cookie).set('x-csrf-token', csrf).expect(201);
    await request(app.getHttpServer()).post(removePath).set('Cookie', cookie).set('x-csrf-token', csrf).expect(400);
  });

  it('preserves recorded cancelled versions, activates today and rejects contradictory dates', async () => {
    const f = await fixture();
    jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-26');
    const future = await sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-11-15', days: [{ exercises: [{ exerciseDefinitionId: f.b.id }] }] });
    const later = await sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-12-15', days: [{ exercises: [{ exerciseDefinitionId: f.a.id }] }] });
    await sala.updateScheduledRoutine(future.id, { effectiveFrom: '2026-11-14', days: [{ name: 'Corregida', exercises: [{ exerciseDefinitionId: f.a.id, repetitions: '8' }] }] });
    const updated = (await sala.listRoutines(f.person.id)).find(r => r.id === future.id)!;
    const day = updated.days[0]!;
    await seedHistory(f.person.id, { routineId: future.id, routineDayId: day.id, month: '2026-11', weeks: Array.from({ length: 4 }, (_, i) => ({ weekNumber: i + 1, exercises: day.exercises.map(e => ({ id: e.id, weightKg: i === 0 ? '42' : null })) })) });
    const records = await training.listMonth(f.person.id, '2026-11');
    await expect(sala.updateScheduledRoutine(future.id, { effectiveFrom: '2026-11-14', days: [] })).rejects.toMatchObject({ response: { code: 'SALA_ROUTINE_HAS_RECORDS' } });
    await expect(sala.updateScheduledRoutine(future.id, { effectiveFrom: '2026-12-16' })).rejects.toMatchObject({ response: { code: 'SALA_ROUTINE_DATE_ORDER' } });
    freezeOperationalDate();
    await sala.cancelScheduledRoutine(future.id);
    jest.useRealTimers();
    expect(await training.listMonth(f.person.id, '2026-11')).toEqual(records);
    expect((await sala.listRoutines(f.person.id)).find(r => r.id === future.id)).toMatchObject({ status: 'HISTORICAL', hasTrainingRecords: true });
    expect((await sala.listRoutines(f.person.id)).find(r => r.id === later.id)?.effectiveFrom).toBe('2026-12-15');
    await sala.updateScheduledRoutine(later.id, { effectiveFrom: '2026-10-26' });
    expect((await training.context(f.person.id)).routine?.id).toBe(later.id);
    await expect(sala.cancelScheduledRoutine(later.id)).rejects.toMatchObject({ response: { code: 'SALA_ROUTINE_NOT_SCHEDULED' } });
  });

  it('edits grouped prescriptions while keeping recorded identities and snapshots intact', async () => {
    const f = await fixture();
    jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-26');
    const routine = await sala.replaceRoutine({
      personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-10-26',
      days: [{ name: 'Fuerza', exercises: [1, 1, 2, 3].map(blockPosition => ({
        exerciseDefinitionId: f.a.id, blockPosition, series: '4', repetitions: '8', load: '40', notes: 'Original',
      })) }],
    });
    const day = routine.days[0]!;
    const [first, second, removed, moved] = day.exercises;
    const weights = await seedHistory(f.person.id, {
      routineId: routine.id, routineDayId: day.id, month: '2026-10',
      weeks: Array.from({ length: 4 }, (_, i) => ({
        weekNumber: i + 1, exercises: day.exercises.map(e => ({ id: e.id, weightKg: i === 0 ? '40' : null })),
      })),
    });

    await sala.updateActiveRoutineExercises(routine.id, { days: [
      { id: day.id, name: 'Tren inferior', exercises: [
        { id: first!.id, series: '3', repetitions: '10', load: '45', notes: 'Actualizada' },
        { id: second!.id, series: '3', repetitions: null, duration: '30' },
        { id: moved!.id, blockPosition: 2 },
        { exerciseDefinitionId: f.b.id, blockPosition: 1, series: '3' },
        { exerciseDefinitionId: f.b.id, blockPosition: 3, series: '5', repetitions: '12' },
      ] },
      { name: 'Segundo', exercises: [{ exerciseDefinitionId: f.b.id, blockPosition: 1, series: '4' }] },
    ] });
    const context = await training.context(f.person.id);
    const updated = context.routine!;
    expect(updated).toMatchObject({ id: routine.id, effectiveFrom: '2026-10-26' });
    expect(context.routines.find(item => item.id === routine.id)?.version).toBe(routine.version);
    expect(updated.days).toHaveLength(2);
    expect(updated.days[0]).toMatchObject({ id: day.id, name: 'Tren inferior' });
    expect(updated.days[1]).toMatchObject({ name: 'Segundo', exercises: [{ blockPosition: 1, series: '4' }] });
    const exercises = updated.days[0]!.exercises;
    expect(exercises).toHaveLength(5);
    expect(exercises).toMatchObject([
      { id: first!.id, blockPosition: 1, series: '3', repetitions: '10', load: '45', notes: 'Actualizada' },
      { id: second!.id, blockPosition: 1, series: '3', repetitions: null, duration: '30' },
      { blockPosition: 1, series: '3', exerciseDefinitionId: f.b.id },
      { id: moved!.id, blockPosition: 2, series: '4' },
      { blockPosition: 3, series: '5', repetitions: '12', exerciseDefinitionId: f.b.id },
    ]);
    const after = await training.listMonth(f.person.id, '2026-10');
    expect(after).toEqual(weights);
    const recorded = after.flatMap(record => record.exercises.map(e => e.routineExerciseId));
    expect(recorded).toContain(removed!.id);
    for (const exercise of [exercises[2]!, exercises[4]!]) expect(recorded).not.toContain(exercise.id);
    expect(await prisma.routine.count({ where: { personId: f.person.id } })).toBe(2);
  });

  it('normalizes empty blocks by occurrence ID and rolls back earlier day changes on a later failure', async () => {
    const f = await fixture();
    jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-26');
    const routine = await sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-10-26', days: [{ name: 'Bloques', exercises: [1,2,2].map(blockPosition => ({ exerciseDefinitionId: f.a.id, blockPosition, series: '4' })) }, { name: 'Segundo', exercises: [{ exerciseDefinitionId: f.b.id }] }] });
    const day = routine.days[0]!, second = routine.days[1]!;
    const retained = day.exercises.slice(1);
    const original = await prisma.routineDay.findMany({ where: { routineId: routine.id }, include: { exercises: { orderBy: { position: 'asc' } } }, orderBy: { position: 'asc' } });
    const otherDay = { id: second.id, exercises: second.exercises.map(e => ({ id: e.id })) };
    for (const exercises of [
      [],
      [{ id: retained[0]!.id }, { id: retained[0]!.id }],
      [{ id: second.exercises[0]!.id }],
      [{ id: retained[0]!.id, exerciseDefinitionId: f.b.id }],
      [{ id: retained[0]!.id, blockPosition: null }],
      [{ id: retained[0]!.id, blockPosition: 3 }],
      [{ id: retained[0]!.id, series: '3' }, { id: retained[1]!.id }],
      [{ id: retained[0]!.id, series: '0' }],
      [{ id: retained[0]!.id, repetitions: '10', duration: '30' }],
    ]) {
      await expect(sala.updateActiveRoutineExercises(routine.id, { days: [{ id: day.id, exercises }, otherDay] })).rejects.toMatchObject({ status: 400 });
    }
    await expect(sala.updateActiveRoutineExercises(routine.id, { days: [{ id: day.id, name: 'No persistir', exercises: retained.map(e => ({ id: e.id })) }, { id: second.id, exercises: [{ exerciseDefinitionId: randomUUID() }] }] })).rejects.toMatchObject({ response: { code: 'SALA_EXERCISE_INVALID' } });
    expect(await prisma.routineDay.findMany({ where: { routineId: routine.id }, include: { exercises: { orderBy: { position: 'asc' } } }, orderBy: { position: 'asc' } })).toEqual(original);
    await sala.updateActiveRoutineExercises(routine.id, { days: [{ id: day.id, exercises: [...retained.map(e => ({ id: e.id })), { exerciseDefinitionId: f.a.id, blockPosition: 2, series: '4' }] }, { id: second.id, exercises: second.exercises.map(e => ({ id: e.id })) }] });
    const exercises = await prisma.routineExercise.findMany({ where: { routineDayId: day.id }, orderBy: { position: 'asc' } });
    expect(exercises.slice(0,2).map(e => e.id)).toEqual(retained.map(e => e.id));
    expect(exercises.map(e => [e.position, e.blockPosition])).toEqual([[1,1],[2,1],[3,1]]);
  });

  it('does not let preexisting zero-length history block an unrelated reschedule', async () => {
    const f = await fixture();
    jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-26');
    const history = await seedHistory(f.person.id, monthly(f));
    await sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-10-19', days: [{ exercises: [{ exerciseDefinitionId: f.a.id }] }] });
    const future = await sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-11-15', days: [{ exercises: [{ exerciseDefinitionId: f.b.id }] }] });
    await sala.updateScheduledRoutine(future.id, { effectiveFrom: '2026-11-16' });
    expect(await training.listMonth(f.person.id, '2026-10')).toEqual(history);
  });
  async function fixture(effectiveFrom = '2026-10-19') {
    const suffix = randomUUID();
    const user = await app.get(InternalUserService).create({ firstName: 'Profesor', lastName: 'Sintético', email: `${suffix}@training.test`, roles: [Role.PROFESSOR] }); users.push(user.id);
    const plan = await prisma.salaPlan.create({ data: { name: `Plan ${suffix}`, monthlyAmount: 1000, weeklySessions: 2 } }); plans.push(plan.id);
    const person = await prisma.person.create({ data: { firstName: 'Alumno', lastName: 'Sintético', dni: suffix, normalizedDni: suffix, phone: '0000000000', birthDate: new Date('1990-01-01'), portalCredential: { create: { pinHash: 'unused-test-hash', mustChangePin: false } } } }); people.push(person.id);
    const participation = await prisma.salaParticipation.create({ data: { personId: person.id, mainProfessorId: user.id, planId: plan.id, startDate: new Date('2026-10-01') } });
    await app.get(HealthDeclarationService).registerPaper(person.id, '2026-10-01', user.id);
    const token = randomUUID(), csrf = randomUUID();
    await prisma.session.create({ data: { personId: person.id, kind: 'PORTAL', secretHash: createHash('sha256').update(token).digest('hex'), csrfToken: csrf, expiresAt: new Date(Date.now() + 86_400_000) } });
    const a = await sala.createExerciseDefinition({ name: `Press ${suffix}`, description: 'Original' }); definitions.push(a.id);
    const b = await sala.createExerciseDefinition({ name: `Remo ${suffix}` }); definitions.push(b.id);
    const routine = await sala.replaceRoutine({ effectiveFrom, personId: person.id, salaParticipationId: participation.id, days: [{ name: 'Fuerza', exercises: [{ exerciseDefinitionId: a.id, series: '3', repetitions: '10', load: '30 kg', rest: '60 s', notes: 'Controlado' }, { exerciseDefinitionId: b.id, duration: '30 s' }, { exerciseDefinitionId: a.id, load: '15 kg' }] }] });
    // 02:00 UTC is still the previous day in Argentina.
    await prisma.routine.update({ where: { id: routine.id }, data: { createdAt: new Date('2026-10-20T02:00:00Z') } });
    const body = { routineId: routine.id, routineDayId: routine.days[0]!.id, date: '2026-10-20', exercises: routine.days[0]!.exercises.map((exercise, i) => ({ id: exercise.id, weightKg: ['32.5', '22', null][i] as string | null })) };
    const cookie = `athleta_portal_session=${token}`;
    return { person, participation, user, routine, a, b, body, csrf, cookie };
  }
  function create(f: Awaited<ReturnType<typeof fixture>>, body: CreateTrainingRecordDto = f.body) { return request(app.getHttpServer()).post('/api/portal/sala/training-records').set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send(body); }
  async function internal(role: Role) {
    const user = await app.get(InternalUserService).create({ firstName: 'Lector', lastName: 'Sintético', email: `${randomUUID()}@training.test`, roles: [role] }); users.push(user.id);
    const auth = app.get(AuthService); await auth.provisionCredential(user.id, 'ValidPass1!');
    await prisma.internalCredential.update({ where: { internalUserId: user.id }, data: { mustChangePassword: false } });
    const login = await request(app.getHttpServer()).post('/api/auth/login').send({ email: user.email, password: 'ValidPass1!' }).expect(200);
    return login.headers['set-cookie'][0] as string;
  }
  function monthly(f: Awaited<ReturnType<typeof fixture>>, month = '2026-10') {
    return { routineId: f.routine.id, routineDayId: f.routine.days[0]!.id, month, weeks: Array.from({ length: 4 }, (_, i) => ({ weekNumber: i + 1, exercises: f.body.exercises.map(e => ({ id: e.id, weightKg: i === 0 ? e.weightKg : null })) })) };
  }
  async function seedHistory(personId: string, body: SaveMonthlyTrainingWeightsDto) {
    await seedMonthlyTrainingWeights(prisma, personId, body);
    return (await training.listMonth(personId, body.month)).filter(record => record.routineId === body.routineId && record.routineDayId === body.routineDayId);
  }
  function portalWeightPath(routineId: string, dayId: string) {
    return `/api/portal/sala/routines/${routineId}/days/${dayId}/weights`;
  }
  function saveWeights(f: Awaited<ReturnType<typeof fixture>>, changes: readonly object[]) {
    return request(app.getHttpServer()).put(portalWeightPath(f.routine.id, f.routine.days[0]!.id))
      .set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send({ changes });
  }
  function saveMonth(f: Awaited<ReturnType<typeof fixture>>, body = monthly(f)) {
    return request(app.getHttpServer()).put('/api/portal/sala/training-records/monthly').set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send(body);
  }
  function originalRecords(personId: string) {
    return prisma.salaTrainingRecord.findMany({
      where: { personId }, orderBy: { id: 'asc' },
      include: { exercises: { orderBy: { id: 'asc' } } },
    });
  }

  async function correctRoutineWeights() {
    await prisma.$transaction(async tx => {
      for (const statement of routineWeightStatements) await tx.$executeRawUnsafe(statement);
    });
  }

  type Weight = string | null;
  const monthlyCases: { name: string; november: Weight[][]; december: Weight[][]; expected: Weight[][]; extra?: number }[] = [
    { name: 'consecutive', november: [['20', '22', '24', null]], december: [['26']], expected: [['20', '22', '24', '26']] },
    { name: 'gaps and repeats A', november: [[null, '50', '50']], december: [['80']], expected: [['50', '50', '80', null]] },
    { name: 'gaps and repeats B', november: [[null, '50', '50']], december: [[null, null, null, '80']], expected: [['50', '50', '80', null]] },
    { name: 'gaps and repeats C', november: [[null, '50', '50']], december: [[null, null, '80']], expected: [['50', '50', '80', null]] },
    { name: 'explicit zero', november: [['0', '50', '50', '50']], december: [['80']], expected: [['50', '50', '50', '80']] },
    { name: 'single entry', november: [['35']], december: [[]], expected: [['35', null, null, null]] },
    { name: 'more than four entries', november: [['10', '20', '30', '40']], december: [['50', '60']], expected: [['10', '20', '30', '40']], extra: 2 },
    {
      name: 'different weeks per exercise',
      november: [['20', '25'], [null, '40'], [null, null, '60']],
      december: [['30'], ['45'], []],
      expected: [['20', '25', '30', null], ['40', '45', null, null], ['60', null, null, null]],
    },
  ];
  it.each(monthlyCases)('consolidates historical weeks per occurrence — $name', async ({ november, december, expected, extra = 0 }) => {
    const f = await fixture('2026-11-01');
    const day = f.routine.days[0]!;
    for (const [month, weights] of [['2026-12', december], ['2026-11', november]] as const) {
      await seedMonthlyTrainingWeights(prisma, f.person.id, {
        ...monthly(f, month),
        weeks: [4, 3, 2, 1].map(weekNumber => ({
          weekNumber,
          exercises: day.exercises.map((e, index) => ({ id: e.id, weightKg: weights[index]?.[weekNumber - 1] ?? null })),
        })),
      }, { includeEmptyWeeks: true });
    }
    const before = await originalRecords(f.person.id);
    await correctRoutineWeights();
    const { body } = await request(app.getHttpServer()).get(portalWeightPath(f.routine.id, day.id))
      .set('Cookie', f.cookie).expect(200);
    const empty = [null, null, null, null];
    expect(body.data.map((row: { weights: Weight[] }) => row.weights)).toEqual(day.exercises.map((_, i) => expected[i] ?? empty));
    const operational = body.data.flatMap((row: { weights: Weight[] }) => row.weights).filter(Boolean).length;
    const positive = before.flatMap(record => record.exercises).filter(entry => entry.weightKg?.gt(0)).length;
    expect(operational + extra).toBe(positive);
    expect(await originalRecords(f.person.id)).toEqual(before);
    if (extra) {
      const { body: history } = await request(app.getHttpServer()).get('/api/portal/sala/training-records/month')
        .query({ month: '2026-12' }).set('Cookie', f.cookie).expect(200);
      expect(history.data.filter((r: { weekNumber: number }) => r.weekNumber <= 2)
        .sort((a: { weekNumber: number }, b: { weekNumber: number }) => a.weekNumber - b.weekNumber)
        .map((r: { exercises: { weightKg: string }[] }) => r.exercises[0]!.weightKg)).toEqual(['50', '60']);
    }
  });

  it.each(['production', 'Ramiro', 'Ramiro rollback'] as const)('deploys the migration through Prisma with %s history', async scenario => {
    const database = `athleta_weights_${randomUUID().replaceAll('-', '')}`;
    const databaseUrl = new URL(process.env.DATABASE_URL!);
    databaseUrl.pathname = `/${database}`;
    const db = new PrismaClient({ datasourceUrl: databaseUrl.href });
    const env = { ...process.env, DATABASE_URL: databaseUrl.href };
    const directory = mkdtempSync(join(tmpdir(), 'athleta-weight-migrations-'));
    const migrationSource = resolve('prisma/migrations');
    const migrationTarget = join(directory, 'migrations');
    const run = promisify(execFile);
    const deploy = () => run('pnpm', ['exec', 'prisma', 'migrate', 'deploy', '--schema', join(directory, 'schema.prisma')], { env });
    const copyMigration = (name: string) => cpSync(join(migrationSource, name), join(migrationTarget, name), { recursive: true });

    try {
      await prisma.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
      mkdirSync(migrationTarget);
      cpSync('prisma/schema.prisma', join(directory, 'schema.prisma'));
      for (const name of readdirSync(migrationSource)) {
        if (name < previousRoutineWeightMigration || name === 'migration_lock.toml') copyMigration(name);
      }
      await deploy();

      const person = await db.person.create({ data: {
        firstName: 'Alumno', lastName: 'Sintético', dni: database, normalizedDni: database, phone: '0000000000', birthDate: new Date('1990-01-01'),
      } });
      const professor = await db.internalUser.create({ data: {
        firstName: 'Profesor', lastName: 'Sintético', email: 'migration@example.test', normalizedEmail: 'migration@example.test',
      } });
      const online = await db.onlineStudent.create({ data: {
        personId: person.id, professorId: professor.id, startDate: new Date('2026-11-01'),
      } });
      const definition = await db.exerciseDefinition.create({ data: { name: 'Press' }, select: { id: true } });
      const examples = monthlyCases.flatMap(({ november, december, expected }) => expected.map((weights, i) => ({
        november: november[i] ?? [], december: december[i] ?? [], expected: weights,
      })));
      const routine = await db.routine.create({
        data: {
          personId: person.id, onlineStudentId: online.id, status: 'ACTIVE', version: 1, effectiveFrom: new Date('2026-11-01'),
          days: { create: { position: 1, exercises: { create: Array.from({ length: examples.length + 1 }, (_, i) => ({
            position: i + 1, exerciseDefinitionId: definition.id,
          })) } } },
        },
        include: { days: { include: { exercises: { orderBy: { position: 'asc' } } } } },
      });
      const day = routine.days[0]!;
      // The snapshot fixture reads the complete exercise definition, which needs the later column.
      const seedMonth = async (month: string, weights: Weight[][]) => {
        for (const weekNumber of [4, 3, 2, 1]) {
          await db.salaTrainingRecord.create({ data: {
            personId: person.id, routineId: routine.id, routineDayId: day.id,
            month, weekNumber, dayPosition: 1,
            exercises: { create: day.exercises.map((exercise, index) => ({
              routineExerciseId: exercise.id, exerciseDefinitionId: definition.id, exerciseName: 'Press',
              position: exercise.position, weightKg: weights[index]?.[weekNumber - 1] ?? null,
            })) },
          } });
        }
      };
      const original = () => db.salaTrainingRecord.findMany({
        orderBy: { id: 'asc' }, include: { exercises: { orderBy: { id: 'asc' } } },
      });
      const savedWeights = () => db.salaRoutineWeight.findMany({ orderBy: [{ weekNumber: 'asc' }, { id: 'asc' }] });
      const last = day.exercises.at(-1)!;
      await seedMonth('2026-11', [...examples.map(example => example.november), ['12', '14']]);
      let preserved: Awaited<ReturnType<typeof savedWeights>> = [];
      if (scenario !== 'production') {
        copyMigration(previousRoutineWeightMigration);
        await deploy();
        const old = await savedWeights();
        expect(old.length).toBeGreaterThan(0);
        const first = await db.salaTrainingRecordExercise.findFirstOrThrow({
          where: { routineExerciseId: day.exercises[0]!.id, record: { month: '2026-11', weekNumber: 1 } },
        });
        await db.$transaction([
          db.salaTrainingRecordExercise.update({ where: { id: first.id }, data: { weightKg: '19' } }),
          db.salaTrainingRecord.update({ where: { id: first.recordId }, data: { updatedAt: new Date() } }),
        ]);
        // The old routine-wide calendar starts at November week 1 in this fixture.
        const edited = old.find(row => row.routineExerciseId === last.id && row.weekNumber === 2)!;
        preserved = [
          await db.salaRoutineWeight.update({ where: { id: edited.id }, data: { weightKg: '0', updatedAt: edited.updatedAt } }),
          await db.salaRoutineWeight.create({ data: {
            routineId: routine.id, routineDayId: day.id, routineExerciseId: last.id, weekNumber: 4, exerciseName: 'Press', weightKg: '77',
          } }),
        ];
      }
      await seedMonth('2026-12', examples.map(example => example.december));
      const history = await original();
      for (const name of readdirSync(migrationSource)) {
        if (name >= previousRoutineWeightMigration && name !== 'migration_lock.toml') copyMigration(name);
      }
      if (scenario === 'Ramiro rollback') {
        const weightsBefore = await savedWeights();
        await db.$executeRaw`CREATE FUNCTION fail_weight_insert() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'synthetic insert failure'; END $$`;
        await db.$executeRaw`CREATE TRIGGER fail_weight_insert BEFORE INSERT ON sala_routine_weights
          FOR EACH STATEMENT EXECUTE FUNCTION fail_weight_insert()`;
        await expect(deploy()).rejects.toThrow(/synthetic insert failure|current transaction is aborted/);
        expect(await savedWeights()).toEqual(weightsBefore);
        expect(await original()).toEqual(history);
        expect(await db.$queryRaw`SELECT applied_steps_count FROM _prisma_migrations
          WHERE migration_name = ${routineWeightMigration} AND finished_at IS NULL AND rolled_back_at IS NULL`)
          .toEqual([{ applied_steps_count: 0 }]);
        return;
      }
      const baseline = join(directory, 'verification.json');
      const verify = (phase: string) => run('pnpm', ['exec', 'tsx', 'scripts/verify-routine-weights.ts', phase, baseline], { env });
      if (scenario === 'Ramiro') {
        const { stdout } = await verify('before');
        expect(JSON.parse(stdout)).toMatchObject({ otras_filas_operativas: 2, pesos_adicionales_en_historial: 2 });
      }
      await deploy();
      if (scenario === 'Ramiro') {
        const { stdout } = await verify('after');
        expect(JSON.parse(stdout)).toMatchObject({ historial_modificado: false, casilleros_operativos_con_diferencias: 0 });
      }

      const rows = await savedWeights();
      for (const [index, example] of examples.entries()) {
        const expected = [...example.expected];
        if (index === 0 && scenario === 'Ramiro') expected[0] = '19';
        expect([1, 2, 3, 4].map(week => rows.find(row =>
          row.routineExerciseId === day.exercises[index]!.id && row.weekNumber === week)?.weightKg?.toString() ?? null)).toEqual(expected);
      }
      expect(rows.filter(row => row.routineExerciseId === last.id).map(row => [row.weekNumber, row.weightKg?.toString()]))
        .toEqual(scenario === 'Ramiro' ? [[1, '12'], [2, '0'], [4, '77']] : [[1, '12'], [2, '14']]);
      for (const row of preserved) expect(rows.find(candidate => candidate.id === row.id)).toEqual(row);
      expect(await original()).toEqual(history);
      expect(await db.$queryRaw`SELECT applied_steps_count FROM _prisma_migrations
        WHERE migration_name = ${routineWeightMigration} AND finished_at IS NOT NULL`).toEqual([{ applied_steps_count: 1 }]);
    } finally {
      await db.$disconnect();
      await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}"`);
      rmSync(directory, { recursive: true, force: true });
    }
  }, 90_000);

  it.each(monthlyCases)('keeps November and December independent — $name', async ({ november, december }) => {
    const f = await fixture('2026-11-01');
    const exercises = f.routine.days[0]!.exercises;
    const periods = [['2026-11', november], ['2026-12', december]] as const;
    const readMonth = (month: string) => request(app.getHttpServer()).get('/api/portal/sala/training-records/month')
      .query({ month }).set('Cookie', f.cookie).expect(200);

    expect((await readMonth('2026-12')).body.data).toEqual([]);
    for (const [month, weights] of periods) {
      await saveMonth(f, {
        ...monthly(f, month),
        weeks: [1, 2, 3, 4].map(weekNumber => ({
          weekNumber,
          exercises: exercises.map((exercise, index) => ({
            id: exercise.id, weightKg: weights[index]?.[weekNumber - 1] ?? null,
          })),
        })),
      }).expect(200);
    }
    for (const [month, weights] of periods) {
      const records = (await readMonth(month)).body.data as Awaited<ReturnType<typeof training.listMonth>>;
      const expected = [1, 2, 3, 4].flatMap(weekNumber => {
        const saved = exercises.map((_, index) => weights[index]?.[weekNumber - 1] ?? null);
        return saved.every(weight => weight === null) ? [] : [[weekNumber, saved]];
      });
      expect(records.every(record => record.month === month && record.date === null && record.routineId === f.routine.id)).toBe(true);
      expect(records.sort((a, b) => a.weekNumber! - b.weekNumber!)
        .map(record => [record.weekNumber, record.exercises.map(entry => entry.weightKg)])).toEqual(expected);
    }
    expect(await prisma.salaRoutineWeight.count({ where: { routineId: f.routine.id } })).toBe(0);
  });

  it('keeps months independent and repeatedly updates the same record, preserving null, zero and snapshots', async () => {
    const f = await fixture();
    const ids: string[] = [];
    for (const [month, weight] of [['2026-09', '50'], ['2026-10', '40'], ['2026-11', '45'], ['2026-12', '55']]) {
      const body = monthly(f, month); body.weeks[0]!.exercises[0]!.weightKg = weight!;
      const response = await saveMonth(f, body).expect(200); ids.push(response.body.data[0].id);
      expect(response.body.data).toHaveLength(1);
      expect(response.body.data[0]).toMatchObject({ date: null, month, weekNumber: 1 });
    }
    expect(new Set(ids).size).toBe(4);
    const original = (await training.listMonth(f.person.id, '2026-10'))[0]!;
    for (const weight of ['45', '47,5', '0']) {
      const body = monthly(f); body.weeks[0]!.exercises[0]!.weightKg = weight;
      const record = (await saveMonth(f, body).expect(200)).body.data[0];
      expect(record.id).toBe(original.id); expect(record.createdAt).toBe(original.createdAt);
      expect(record.exercises[0]).toMatchObject({ ...original.exercises[0], weightKg: weight.replace(',', '.') });
    }
    const empty = monthly(f); empty.weeks.forEach(w => w.exercises.forEach(e => { e.weightKg = null; }));
    expect((await saveMonth(f, empty).expect(200)).body.data).toHaveLength(1);
    expect(await prisma.routine.count({ where: { personId: f.person.id } })).toBe(1);
    expect((await training.listMonth(f.person.id, '2026-11'))[0]!.exercises[0]!.weightKg).toBe('45');
  });
  it('saves and corrects four weeks while preserving historical weeks five and six in queries', async () => {
    const f = await fixture();
    const body = monthly(f);
    body.weeks.forEach(week => { week.exercises[0]!.weightKg = String(week.weekNumber * 10); });
    await saveMonth(f, body).expect(200);
    const source = await prisma.salaTrainingRecord.findFirstOrThrow({ where: { personId: f.person.id, weekNumber: 1 }, include: { exercises: true } });
    for (const weekNumber of [5, 6]) {
      await prisma.salaTrainingRecord.create({ data: {
        personId: source.personId, routineId: source.routineId, routineDayId: source.routineDayId,
        month: source.month, date: null, weekNumber, dayName: source.dayName, dayPosition: source.dayPosition,
        exercises: { create: source.exercises.map(entry => ({
          routineExerciseId: entry.routineExerciseId, exerciseDefinitionId: entry.exerciseDefinitionId,
          exerciseName: entry.exerciseName, position: entry.position, blockPosition: entry.blockPosition,
          series: entry.series, repetitions: entry.repetitions, duration: entry.duration,
          load: entry.load, rest: entry.rest, notes: entry.notes, weightKg: String(weekNumber * 10),
        })) },
      } });
    }
    const historical = (await training.listMonth(f.person.id, body.month)).filter(record => record.weekNumber! > 4);
    expect(historical.map(record => record.weekNumber).sort()).toEqual([5, 6]);
    body.weeks.forEach(week => { week.exercises[0]!.weightKg = String(week.weekNumber * 10 + 1); });
    await saveMonth(f, body).expect(200);
    const records = (await request(app.getHttpServer()).get('/api/portal/sala/training-records/month').query({ month: body.month }).set('Cookie', f.cookie).expect(200)).body.data;
    expect(records).toHaveLength(6);
    for (const week of body.weeks) expect(records).toEqual(expect.arrayContaining([expect.objectContaining({ weekNumber: week.weekNumber, exercises: expect.arrayContaining([expect.objectContaining({ routineExerciseId: week.exercises[0]!.id, weightKg: week.exercises[0]!.weightKg })]) })]));
    expect(records.filter((record: { weekNumber: number }) => record.weekNumber > 4)).toEqual(historical);
    for (const record of historical) expect(await training.detail(f.person.id, record.id)).toEqual(record);
  });
  it('saves multiple weeks atomically, rejects invalid entries, ownership, month and weeks, and prevents concurrent duplicates', async () => {
    const f = await fixture(); const body = monthly(f);
    body.weeks[3]!.exercises[1]!.weightKg = '60';
    const results = await Promise.all([saveMonth(f, body), saveMonth(f, body)]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(2);
    const before = await training.listMonth(f.person.id, '2026-10');
    for (const invalid of [
      { ...body, month: '2026-13' }, { ...body, routineId: randomUUID() }, { ...body, routineDayId: randomUUID() },
      { ...body, weeks: body.weeks.slice(0, 3) },
      { ...body, weeks: [...body.weeks, { ...body.weeks[0]!, weekNumber: 5 }] },
      { ...body, weeks: body.weeks.map((w, i) => i === 3 ? { ...w, weekNumber: 1.5 } : w) },
      { ...body, weeks: body.weeks.map((w, i) => i === 3 ? { ...w, weekNumber: 0 } : w) },
      { ...body, weeks: body.weeks.map((w, i) => i === 3 ? { ...w, weekNumber: 5 } : w) },
      { ...body, weeks: body.weeks.map((w, i) => i === 3 ? { ...w, weekNumber: 1 } : w) },
      { ...body, weeks: body.weeks.map((w, i) => i === 3 ? { ...w, exercises: w.exercises.map((e, j) => j === 0 ? { ...e, id: randomUUID() } : e) } : w) },
    ]) await saveMonth(f, invalid).expect(400);
    expect(await training.listMonth(f.person.id, '2026-10')).toEqual(before);
    await request(app.getHttpServer()).put('/api/portal/sala/training-records/monthly').set('Cookie', f.cookie).send(body).expect(403);
    const other = await fixture(); await saveMonth(other, body).expect(400);
    // An invalid final week causes rollback even when the first week changed.
    const bad = monthly(f); bad.weeks[0]!.exercises[0]!.weightKg = '99'; bad.weeks[3]!.exercises[0]!.id = randomUUID();
    await expect(training.saveMonthlyWeights(f.person.id, bad)).rejects.toThrow();
    expect(await training.listMonth(f.person.id, '2026-10')).toEqual(before);
  });
  it.each([1, 2])('restores November with %i historical weeks containing a value and appends an operational weight', async usedWeeks => {
    const f = await fixture('2026-11-17');
    const day = f.routine.days[0]!;
    for (const month of ['2026-11', '2026-12']) {
      await seedMonthlyTrainingWeights(prisma, f.person.id, {
        routineId: f.routine.id, routineDayId: day.id, month,
        weeks: [1, 2, 3, 4].map(weekNumber => ({
          weekNumber,
          exercises: [
            { id: day.exercises[0]!.id, weightKg: month === '2026-11' && weekNumber === 1 ? '35' : null },
            { id: day.exercises[1]!.id, weightKg: month === '2026-11' && weekNumber === 3 && usedWeeks === 2 ? '0' : null },
          ],
        })),
      }, { includeEmptyWeeks: true });
    }
    const before = await originalRecords(f.person.id);
    expect(before).toHaveLength(8);
    await correctRoutineWeights();
    jest.spyOn(training as unknown as { today(): string }, 'today').mockReturnValue('2026-12-02');
    const read = async () => (await request(app.getHttpServer()).get(portalWeightPath(f.routine.id, day.id))
      .set('Cookie', f.cookie).expect(200)).body.data;
    expect((await read())[0].weights).toEqual(['35', null, null, null]);
    expect((await read())[1].weights).toEqual([null, null, null, null]);
    await saveWeights(f, [{ id: day.exercises[0]!.id, previousWeightKg: null, weekNumber: 2, weightKg: '38' }]).expect(200);
    expect((await read())[0].weights).toEqual(['35', '38', null, null]);
    expect(await originalRecords(f.person.id)).toEqual(before);
  });

  it('excludes incompatible occurrence references and preserves all history', async () => {
    const f = await fixture();
    const other = await fixture();
    await seedHistory(f.person.id, monthly(f, '2026-11'));
    const foreignExerciseId = other.routine.days[0]!.exercises[0]!.id;
    const record = await prisma.salaTrainingRecord.findFirstOrThrow({ where: { routineId: f.routine.id }, include: { exercises: { orderBy: { position: 'asc' } } } });
    await prisma.salaTrainingRecordExercise.update({ where: { id: record.exercises[0]!.id }, data: { routineExerciseId: foreignExerciseId } });
    const historical = await training.detail(f.person.id, record.id);
    await correctRoutineWeights();
    const weights = await training.routineWeights(f.person.id, f.routine.id, f.routine.days[0]!.id);
    expect(weights.some(row => row.id === foreignExerciseId)).toBe(false);
    expect(weights[0]?.weights).toEqual([null, null, null, null]);
    expect(weights[1]?.weights).toEqual(['22', null, null, null]);
    expect(await training.detail(f.person.id, record.id)).toEqual(historical);
  });
  it('takes the first four positive weights and audits later weights including week six', async () => {
    const f = await fixture();
    const day = f.routine.days[0]!;
    const id = day.exercises[0]!.id;
    for (const [month, weeks] of [
      ['2026-11', [[1, '10'], [2, '20'], [4, '30'], [5, '40'], [6, '50']]],
      ['2026-12', [[1, '60']]],
    ] as const) {
      await seedHistory(f.person.id, {
        routineId: f.routine.id, routineDayId: day.id, month,
        weeks: weeks.map(([weekNumber, weightKg]) => ({ weekNumber, exercises: [{ id, weightKg }] })),
      });
    }
    const before = await originalRecords(f.person.id);
    await correctRoutineWeights();
    expect((await training.routineWeights(f.person.id, f.routine.id, day.id))[0]?.weights).toEqual(['10', '20', '30', '40']);
    expect(await prisma.$queryRaw(Prisma.sql`
      WITH ${Prisma.raw(routineWeightCandidates)}
      SELECT count(*)::int AS omitted FROM chronological WHERE week_number > 4 AND routine_id = ${f.routine.id}::uuid
    `)).toEqual([{ omitted: 2 }]);

    const history = await request(app.getHttpServer()).get('/api/portal/sala/training-records/month')
      .query({ month: '2026-11' }).set('Cookie', f.cookie).expect(200);
    const records: { weekNumber: number; exercises: { weightKg: string }[] }[] = history.body.data;
    expect(records.sort((a, b) => a.weekNumber - b.weekNumber).map(row => [row.weekNumber, row.exercises[0]?.weightKg]))
      .toEqual([[1, '10'], [2, '20'], [4, '30'], [5, '40'], [6, '50']]);
    expect(await originalRecords(f.person.id)).toEqual(before);
  });
  it('keeps two students and historical and online routines isolated, including retired decimal weights', async () => {
    const f = await fixture('2026-10-01');
    const other = await fixture('2026-10-01');
    const oldDay = f.routine.days[0]!;
    const retired = oldDay.exercises[0]!;
    const decimal = '17.123456789012345678901234567891';
    await seedMonthlyTrainingWeights(prisma, f.person.id, {
      ...monthly(f, '2026-11'), weeks: [{ weekNumber: 5, exercises: [{ id: retired.id, weightKg: decimal }] }],
    });
    await prisma.routineExercise.delete({ where: { id: retired.id } });
    const onlineStudent = await prisma.onlineStudent.create({
      data: { personId: f.person.id, professorId: f.user.id, startDate: new Date('2026-11-01') },
    });
    const makeRoutine = (personId: string, exerciseDefinitionId: string, owner: { onlineStudentId: string } | { salaParticipationId: string }) => prisma.routine.create({
      data: {
        personId, ...owner, status: 'HISTORICAL', version: 2, effectiveFrom: new Date('2026-11-01'),
        days: { create: { position: 1, exercises: { create: { position: 1, exerciseDefinitionId } } } },
      },
      include: { days: { include: { exercises: true } } },
    });
    const online = await makeRoutine(f.person.id, f.a.id, { onlineStudentId: onlineStudent.id });
    const sameCatalog = await makeRoutine(other.person.id, f.a.id, { salaParticipationId: other.participation.id });
    for (const [routine, weight] of [[online, '25'], [sameCatalog, '30']] as const) {
      const day = routine.days[0]!;
      await seedMonthlyTrainingWeights(prisma, routine.personId, {
        routineId: routine.id, routineDayId: day.id, month: '2026-12',
        weeks: [{ weekNumber: 6, exercises: [{ id: day.exercises[0]!.id, weightKg: weight }] }],
      });
    }
    const before = await Promise.all([originalRecords(f.person.id), originalRecords(other.person.id)]);
    await correctRoutineWeights();
    expect(await training.routineWeights(f.person.id, f.routine.id, oldDay.id))
      .toContainEqual(expect.objectContaining({ id: retired.id, retired: true, weights: [decimal, null, null, null] }));
    expect((await training.routineWeights(f.person.id, online.id, online.days[0]!.id))[0]?.weights)
      .toEqual(['25', null, null, null]);
    expect((await training.routineWeights(other.person.id, sameCatalog.id, sameCatalog.days[0]!.id))[0]?.weights)
      .toEqual(['30', null, null, null]);
    expect(await Promise.all([originalRecords(f.person.id), originalRecords(other.person.id)])).toEqual(before);
  });

  it('rejects wrong owners, unsupported slots and missing CSRF and serializes simultaneous saves', async () => {
    const f = await fixture();
    const other = await fixture();
    const day = f.routine.days[0]!;
    const change = { id: day.exercises[0]!.id, previousWeightKg: null, weekNumber: 1, weightKg: '35' };
    const path = portalWeightPath(f.routine.id, day.id);
    const results = await Promise.all([saveWeights(f, [change]), saveWeights(f, [change])]);
    expect(results.map(result => result.status)).toEqual([200, 200]);
    expect(await prisma.salaRoutineWeight.count({ where: { routineId: f.routine.id } })).toBe(1);
    await saveWeights(f, [{ ...change, weightKg: '36' }]).expect(409);
    for (const invalid of [[{ ...change, weekNumber: 5 }], [change, change], [{ ...change, weightKg: '-1' }],
      [{ ...change, id: other.routine.days[0]!.exercises[0]!.id }], [{ ...change, previousWeightKg: undefined }]]) {
      await saveWeights(f, invalid).expect(400);
    }
    await request(app.getHttpServer()).put(path).set('Cookie', f.cookie).send({ changes: [change] }).expect(403);
    await request(app.getHttpServer()).get(path).set('Cookie', other.cookie).expect(404);
    await request(app.getHttpServer()).put(path).set('Cookie', other.cookie).set('x-csrf-token', other.csrf).send({ changes: [change] }).expect(404);
    const disjoint = await Promise.all([
      saveWeights(f, [{ ...change, weekNumber: 2, weightKg: '0' }]),
      saveWeights(f, [{ ...change, weekNumber: 3, weightKg: '37' }]),
    ]);
    expect(disjoint.map(result => result.status)).toEqual([200, 200]);
    expect((await training.routineWeights(f.person.id, f.routine.id, day.id))[0]?.weights).toEqual(['35', '0', '37', null]);
  });
  it('round-trips the supported Decimal precision in editable notation', async () => {
    const f = await fixture();
    const id = f.routine.days[0]!.exercises[0]!.id;
    const values = ['12345678901234567890123456789012345.123456789012345678901234567891', '0.000000000000000000000000000001'];
    const saved = await saveWeights(f, values.map((weightKg, index) => ({
      id, weekNumber: index + 1, previousWeightKg: null, weightKg,
    }))).expect(200);
    expect(saved.body.data[0].weights).toEqual([...values, null, null]);
  });
  it('resolves scheduled assignments, rejects backwards assignments, preserves zero-period versions and allows retrospective first months', async () => {
    const f = await fixture();
    await saveMonth(f, monthly(f, '2026-09')).expect(200);
    const future = await sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-12-01', days: [{ exercises: [{ exerciseDefinitionId: f.a.id }] }] });
    expect((await training.context(f.person.id)).routine?.id).toBe(f.routine.id);
    expect((await sala.listRoutines(f.person.id)).find(r => r.id === future.id)?.status).toBe('SCHEDULED');
    await expect(sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-11-30', days: [] })).rejects.toMatchObject({ response: { code: 'SALA_ROUTINE_DATE_ORDER', message: 'Primero editá o eliminá la próxima programación: la nueva rutina no puede comenzar antes de la última asignada.' } });
    const replacement = await sala.duplicateRoutine(future.id, '2026-12-01');
    const saved = { ...monthly(f, '2026-12'), routineId: future.id, routineDayId: future.days[0]!.id, weeks: monthly(f).weeks.map(w => ({ ...w, exercises: future.days[0]!.exercises.map(e => ({ id: e.id, weightKg: '20' })) })) };
    await saveMonth(f, saved).expect(400);
    jest.spyOn(training as unknown as { today(): string }, 'today').mockReturnValue('2026-12-01');
    expect((await training.context(f.person.id)).routine?.id).toBe(replacement.id);
    jest.spyOn(training as unknown as { today(): string }, 'today').mockReturnValue('2026-10-26');
    expect(await prisma.routine.count({ where: { personId: f.person.id } })).toBe(3);
  });
  it('keeps legacy records separate, correctable and unchanged after monthly saves', async () => {
    const f = await fixture(); const legacy = (await create(f).expect(201)).body.data;
    await saveMonth(f).expect(200);
    const records = await training.listMonth(f.person.id, '2026-10'); expect(records).toHaveLength(2);
    expect(records.find(r => r.id === legacy.id)).toEqual(legacy);
    const corrected = await training.correct(f.person.id, legacy.id, { exercises: legacy.exercises.map((e: { id: string }) => ({ id: e.id, weightKg: '0' })) });
    expect(corrected).toMatchObject({ id: legacy.id, date: legacy.date, month: null, weekNumber: null });
    const monthlyRecord = records.find(r => r.date === null)!;
    expect((await training.correct(f.person.id, monthlyRecord.id, { exercises: monthlyRecord.exercises.map(e => ({ id: e.id, weightKg: '42.5' })) })).month).toBe('2026-10');
  });
  it('keeps no-op saves unchanged and uses monthly weights as previous references without leaking future months', async () => {
    const f = await fixture(); const body = monthly(f);
    const saved = (await saveMonth(f, body).expect(200)).body.data;
    expect((await saveMonth(f, body).expect(200)).body.data).toEqual(saved);
    const future = monthly(f, '2026-11'); future.weeks[0]!.exercises[0]!.weightKg = '99'; await saveMonth(f, future).expect(200);
    expect((await training.context(f.person.id, '2026-10-26')).routine?.days[0]?.exercises[0]?.lastWeightKg).toBe('32.5');
    expect((await training.context(f.person.id, '2026-11-01')).routine?.days[0]?.exercises[0]?.lastWeightKg).toBe('99');
  });
  it('keeps four slots of two mid-month prescriptions separate, including advance entries', async () => {
    const f = await fixture();
    const next = await sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2026-11-15', days: [{ name: 'Segunda', exercises: [{ exerciseDefinitionId: f.a.id }] }] });
    const firstBody = monthly(f, '2026-11'); firstBody.weeks[3]!.exercises[0]!.weightKg = '25';
    await saveMonth(f, firstBody).expect(200);
    const nextBody = { routineId: next.id, routineDayId: next.days[0]!.id, month: '2026-11', weeks: Array.from({ length: 4 }, (_, i) => ({ weekNumber: i + 1, exercises: next.days[0]!.exercises.map(e => ({ id: e.id, weightKg: i === 3 ? '35' : null })) })) };
    await saveMonth(f, nextBody).expect(200);
    const records = await training.listMonth(f.person.id, '2026-11');
    expect(records.filter(r => r.weekNumber === 4).map(r => [r.routineId, r.exercises[0]?.weightKg])).toEqual(expect.arrayContaining([[f.routine.id, '25'], [next.id, '35']]));
    await saveMonth(f, monthly(f, '2026-12')).expect(400);
    const context = (await request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200)).body.data;
    expect(context.routine).toMatchObject({ id: f.routine.id, status: 'ACTIVE' });
  });
  it('preserves and corrects monthly records of a same-day superseded routine without admitting new monthly writes', async () => {
    const f = await fixture(); const saved = (await seedHistory(f.person.id, monthly(f)))[0]!;
    const latest = await sala.duplicateRoutine(f.routine.id, '2026-10-19');
    await saveMonth(f).expect(400);
    await saveWeights(f, [{ id: f.routine.days[0]!.exercises[0]!.id, weightKg: '45', previousWeightKg: null, weekNumber: 1 }]).expect(409);
    expect(await training.detail(f.person.id, saved.id)).toEqual(saved);
    expect((await training.context(f.person.id)).routine?.id).toBe(latest.id);
    expect((await sala.listRoutines(f.person.id)).find(r => r.id === f.routine.id)?.status).toBe('HISTORICAL');
    const corrected = await training.correct(f.person.id, saved.id, { exercises: saved.exercises.map((e: { id: string }) => ({ id: e.id, weightKg: '45' })) });
    expect(corrected).toMatchObject({ id: saved.id, month: '2026-10', weekNumber: 1, date: null });
  });
  it('protects both current and scheduled prescriptions in retirement and participation leave impact', async () => {
    const f = await fixture(); const saved = (await seedHistory(f.person.id, monthly(f)))[0]!;
    const future = await sala.replaceRoutine({ personId: f.person.id, salaParticipationId: f.participation.id, effectiveFrom: '2099-12-01', days: [{ exercises: [{ exerciseDefinitionId: f.a.id }] }] });
    expect((await sala.leaveImpact(f.participation.id)).activeRoutines).toBe(2);
    await expect(sala.retireExerciseDefinition(f.a.id, false)).rejects.toMatchObject({ response: { details: { activeRoutines: 2 } } });
    expect((await sala.retireExerciseDefinition(f.a.id, true)).affectedActiveRoutines).toBe(2);
    expect(await training.detail(f.person.id, saved.id)).toEqual(saved);
    expect(await prisma.routineExercise.count({ where: { routineDay: { routineId: future.id } } })).toBe(0);
  });
  it('rolls back every weekly write when persistence fails on the final week', async () => {
    const f = await fixture(); const body = monthly(f); body.weeks[3]!.exercises[0]!.weightKg = '99';
    const name = `training_rollback_${randomUUID().replaceAll('-', '')}`;
    await prisma.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.person_id = '${f.person.id}'::uuid AND NEW.week_number = 4 THEN RAISE EXCEPTION 'synthetic final week failure'; END IF; RETURN NEW; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON sala_training_records FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    try {
      await expect(training.saveMonthlyWeights(f.person.id, body)).rejects.toThrow();
      expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(0);
      expect(await prisma.salaTrainingRecordExercise.count({ where: { record: { personId: f.person.id } } })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER ${name} ON sala_training_records`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION ${name}()`);
    }
  });
  it('rolls back every weekly write when persistence fails on the final week', async () => {
    const f = await fixture();
    const day = f.routine.days[0]!;
    const name = `training_rollback_${randomUUID().replaceAll('-', '')}`;
    await prisma.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.routine_id = '${f.routine.id}'::uuid AND NEW.week_number = 4 THEN RAISE EXCEPTION 'synthetic final week failure'; END IF; RETURN NEW; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON sala_routine_weights FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    try {
      const changes = [1, 4].map(weekNumber => ({ id: day.exercises[0]!.id, previousWeightKg: null, weekNumber, weightKg: '20' }));
      await expect(training.saveRoutineWeights(f.person.id, f.routine.id, day.id, { changes })).rejects.toThrow();
      expect(await prisma.salaRoutineWeight.count({ where: { routineId: f.routine.id } })).toBe(0);
      expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER ${name} ON sala_routine_weights`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION ${name}()`);
    }
  });
  it('moves legacy online assignments without changing routine, exercise, weight, payment or reservation identities', async () => {
    const online = await fixture();
    const physical = await fixture();
    await create(online).expect(201);
    await create(physical).expect(201);
    const sql = readFileSync('prisma/migrations/20261127120000_online_students/migration.sql', 'utf8');
    await prisma.$transaction(async tx => {
      await tx.$executeRaw`CREATE SCHEMA legacy_online_migration`;
      await tx.$executeRaw`SET LOCAL search_path = legacy_online_migration, public`;
      const tables = [
        'people', 'internal_users', 'sala_plans', 'sala_participations', 'routines',
        'routine_days', 'routine_exercises', 'sala_training_records', 'sala_training_record_exercises',
        'sala_payments', 'one_off_reservations',
      ];
      for (const table of tables) {
        await tx.$executeRawUnsafe(`CREATE TABLE "${table}" AS SELECT * FROM public."${table}"`);
      }
      await tx.$executeRaw`ALTER TABLE people ADD PRIMARY KEY (id)`;
      await tx.$executeRaw`ALTER TABLE internal_users ADD PRIMARY KEY (id)`;
      await tx.$executeRaw`ALTER TABLE sala_participations ADD PRIMARY KEY (id)`;
      await tx.$executeRaw`ALTER TABLE routines DROP COLUMN online_student_id, ALTER COLUMN sala_participation_id SET NOT NULL, ADD CONSTRAINT routines_sala_participation_id_fkey FOREIGN KEY (sala_participation_id) REFERENCES sala_participations(id)`;
      await tx.$executeRaw`CREATE UNIQUE INDEX routines_one_active_per_person ON routines(person_id) WHERE status = 'ACTIVE'`;
      await tx.$executeRaw`UPDATE sala_plans SET is_online = true WHERE id = ${online.participation.planId}::uuid`;
      const snapshot = (table: string) => tx.$queryRawUnsafe(`SELECT to_jsonb(t) AS data FROM "${table}" t ORDER BY id`);
      const unchanged = tables.filter(table => !['routines', 'sala_participations'].includes(table));
      const before = await Promise.all(unchanged.map(snapshot));
      const physicalBefore = await tx.$queryRaw`SELECT to_jsonb(r) AS data FROM routines r WHERE id = ${physical.routine.id}::uuid`;
      const legacyBefore = await tx.$queryRaw`SELECT to_jsonb(r) - 'sala_participation_id' AS data FROM routines r WHERE id = ${online.routine.id}::uuid`;
      for (const statement of sql.split(';').map(item => item.trim()).filter(item => item && !['BEGIN', 'COMMIT'].includes(item))) {
        await tx.$executeRawUnsafe(statement);
      }
      expect(await Promise.all(unchanged.map(snapshot))).toEqual(before);
      expect(await tx.$queryRaw`SELECT to_jsonb(r) - 'online_student_id' AS data FROM routines r WHERE id = ${physical.routine.id}::uuid`).toEqual(physicalBefore);
      expect(await tx.$queryRaw`SELECT to_jsonb(r) - 'online_student_id' - 'sala_participation_id' AS data FROM routines r WHERE id = ${online.routine.id}::uuid`).toEqual(legacyBefore);
      expect(await tx.$queryRaw`SELECT id, professor_id, person_id, end_date FROM online_students`).toEqual([{
        id: online.participation.id, professor_id: online.participation.mainProfessorId, person_id: online.person.id, end_date: null,
      }]);
      expect(await tx.$queryRaw`SELECT id, online_student_id, sala_participation_id FROM routines WHERE id = ${online.routine.id}::uuid`).toEqual([
        { id: online.routine.id, online_student_id: online.participation.id, sala_participation_id: null },
      ]);
      expect(await tx.$queryRaw`SELECT end_date FROM sala_participations WHERE id = ${online.participation.id}::uuid`).toEqual([{ end_date: expect.any(Date) }]);
      await tx.$executeRaw`DROP SCHEMA legacy_online_migration CASCADE`;
    });
  });

  it('filters online weight records by professor even when a person also attends in person', async () => {
    const f = await fixture();
    const other = await internal(Role.PROFESSOR);
    const admin = await internal(Role.ADMINISTRATIVE);
    const link = await prisma.onlineStudent.create({ data: { personId: f.person.id, professorId: f.participation.mainProfessorId, startDate: new Date('2026-10-01') } });
    const online = await sala.replaceRoutine({ personId: f.person.id, onlineStudentId: link.id, effectiveFrom: '2026-10-18', days: [{ exercises: [{ exerciseDefinitionId: f.a.id }] }] });
    const day = online.days[0]!;
    const weights = await seedHistory(f.person.id, {
      routineId: online.id, routineDayId: day.id, month: '2026-10',
      weeks: [1, 2, 3, 4].map(weekNumber => ({ weekNumber, exercises: [{ id: day.exercises[0]!.id, weightKg: '27' }] })),
    });
    const inPerson = (await create(f).expect(201)).body.data;
    const url = `/api/sala/people/${f.person.id}/training-records`;
    const http = request(app.getHttpServer());
    expect((await http.get(url).set('Cookie', other).expect(200)).body.data).toEqual([expect.objectContaining({ id: inPerson.id })]);
    expect((await http.get(url + '/month?month=2026-10').set('Cookie', other).expect(200)).body.data).toEqual([expect.objectContaining({ id: inPerson.id })]);
    await http.get(url + '/' + weights[0]!.id).set('Cookie', other).expect(404);
    expect((await http.get(url + '/' + weights[0]!.id).set('Cookie', admin).expect(200)).body.data).toMatchObject({ id: weights[0]!.id, exercises: [expect.objectContaining({ weightKg: '27' })] });
    await correctRoutineWeights();
    const operational = `/api/sala/people/${f.person.id}/routines/${online.id}/days/${day.id}/weights`;
    await http.get(operational).set('Cookie', other).expect(404);
    expect((await http.get(operational).set('Cookie', admin).expect(200)).body.data).toEqual([
      expect.objectContaining({ id: day.exercises[0]!.id, weights: ['27', '27', '27', '27'] }),
    ]);
    expect((await training.context(f.person.id, undefined, link.id)).routine?.id).toBe(online.id);
    expect((await training.context(f.person.id)).routine?.id).toBe(f.routine.id);
  });

  it('backfills operational effective dates and preserves legacy IDs, dates, weights and snapshots through the migration SQL', async () => {
    const f = await fixture(); await create(f).expect(201);
    const sql = readFileSync('prisma/migrations/20261104120000_routine_periods_monthly_weights/migration.sql', 'utf8');
    await prisma.$transaction(async tx => {
      // Recreate the pre-migration shape in transaction-local tables. PostgreSQL
      // resolves these before public tables; production and other suites are untouched.
      await tx.$executeRaw`CREATE TEMP TABLE routines ON COMMIT DROP AS SELECT * FROM public.routines`;
      await tx.$executeRaw`ALTER TABLE routines DROP COLUMN effective_from`;
      await tx.$executeRaw`CREATE TEMP TABLE sala_training_records ON COMMIT DROP AS SELECT * FROM public.sala_training_records WHERE date IS NOT NULL`;
      await tx.$executeRaw`ALTER TABLE sala_training_records DROP COLUMN month, DROP COLUMN week_number, ALTER COLUMN date SET NOT NULL`;
      await tx.$executeRaw`CREATE TEMP TABLE sala_training_record_exercises ON COMMIT DROP AS SELECT * FROM public.sala_training_record_exercises`;
      const before = await tx.$queryRaw`SELECT to_jsonb(r) AS data FROM sala_training_records r ORDER BY id`;
      const snapshots = await tx.$queryRaw`SELECT to_jsonb(e) AS data FROM sala_training_record_exercises e ORDER BY id`;
      const routines = await tx.$queryRaw`SELECT to_jsonb(r) AS data FROM routines r ORDER BY id`;
      for (const statement of sql.split(';').filter(statement => statement.trim())) await tx.$executeRawUnsafe(statement);
      expect(await tx.$queryRaw`SELECT to_jsonb(r) - 'month' - 'week_number' AS data FROM sala_training_records r ORDER BY id`).toEqual(before);
      expect(await tx.$queryRaw`SELECT to_jsonb(e) AS data FROM sala_training_record_exercises e ORDER BY id`).toEqual(snapshots);
      expect(await tx.$queryRaw`SELECT to_jsonb(r) - 'effective_from' AS data FROM routines r ORDER BY id`).toEqual(routines);
      const dates = await tx.$queryRaw<{ date: string }[]>`SELECT effective_from::text AS date FROM routines WHERE id = ${f.routine.id}::uuid`;
      expect(dates[0]?.date).toBe('2026-10-19');
    });
  });
  it('accepts weekly future references, preserves traditional limits and prevents duplicates across months', async () => {
    const f = await fixture();
    await prisma.routine.update({ where: { id: f.routine.id }, data: { effectiveFrom: new Date('2026-11-15') } });
    const body = { ...f.body, date: '2026-11-30', allowFuture: true };
    await create(f, { ...f.body, date: body.date }).expect(400);
    const saved = await create(f, body).expect(201);
    await create(f, { ...body, date: '2026-12-01' }).expect(409);
    expect((await training.listMonth(f.person.id, '2026-11')).map(r => r.id)).toEqual([saved.body.data.id]);
    const exercises = saved.body.data.exercises.map((e: { id: string; weightKg: string | null }, i: number) => ({ id: e.id, weightKg: i === 0 ? '45' : e.weightKg }));
    const corrected = await training.correct(f.person.id, saved.body.data.id, { exercises });
    expect(corrected.exercises.map(e => e.weightKg)).toEqual(['45', '22', null]);
    expect(corrected.exercises[0]!.exerciseName).toBe(saved.body.data.exercises[0].exerciseName);
    expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(1);
  });
  it('recovers and repeatedly corrects a retrospective shared week without altering assignment or snapshots', async () => {
    const f = await fixture();
    const assigned = new Date('2026-11-03T12:00:00Z');
    await prisma.routine.update({ where: { id: f.routine.id }, data: { createdAt: assigned, effectiveFrom: new Date('2026-11-03') } });
    const saved = (await create(f, { ...f.body, date: '2026-10-26', allowFuture: true }).expect(201)).body.data;
    expect((await training.listMonth(f.person.id, '2026-10'))[0]!.id).toBe(saved.id);
    await create(f, { ...f.body, date: '2026-11-01', allowFuture: true }).expect(409);
    for (const weight of ['45', '48']) {
      const corrected = await training.correct(f.person.id, saved.id, { exercises: saved.exercises.map((e: { id: string; weightKg: string | null }, i: number) => ({ id: e.id, weightKg: i ? e.weightKg : weight })) });
      expect(corrected).toEqual({ ...saved, updatedAt: corrected.updatedAt, exercises: saved.exercises.map((e: object, i: number) => i ? e : { ...e, weightKg: weight }) });
    }
    expect((await prisma.routine.findUniqueOrThrow({ where: { id: f.routine.id } })).createdAt).toEqual(assigned);
    expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(1);
  });
  it('returns all owned versions without records and validates historical periods including midweek transitions', async () => {
    const f = await fixture(), other = await fixture();
    await prisma.routine.update({ where: { id: f.routine.id }, data: { createdAt: new Date('2026-09-01T12:00:00Z'), effectiveFrom: new Date('2026-09-01') } });
    const second = await sala.replaceRoutine({ effectiveFrom: '2026-10-15', personId: f.person.id, salaParticipationId: f.participation.id, days: [{ name: 'Segunda', exercises: [{ exerciseDefinitionId: f.b.id }] }] });
    await prisma.routine.update({ where: { id: second.id }, data: { createdAt: new Date('2026-10-15T12:00:00Z') } });
    const third = await sala.replaceRoutine({ effectiveFrom: '2026-11-01', personId: f.person.id, salaParticipationId: f.participation.id, days: [{ name: 'Tercera', exercises: [{ exerciseDefinitionId: f.a.id }] }] });
    await prisma.routine.update({ where: { id: third.id }, data: { createdAt: new Date('2026-11-01T12:00:00Z') } });
    const response = await request(app.getHttpServer()).get('/api/portal/sala/training-context').set('Cookie', f.cookie).expect(200);
    expect(response.body.data.routines.map((r: { id: string; version: number; createdOn: string }) => [r.id, r.version, r.createdOn])).toEqual([[f.routine.id, 1, '2026-09-01'], [second.id, 2, '2026-10-15'], [third.id, 3, '2026-11-01']]);
    expect(response.body.data.routines[0]).not.toHaveProperty('personId');
    expect(response.body.data.routines[0]).not.toHaveProperty('salaParticipationId');
    expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(0);
    const own = await request(app.getHttpServer()).get('/api/portal/sala/training-context').set('Cookie', other.cookie).expect(200);
    expect(own.body.data.routines.map((r: { id: string }) => r.id)).toEqual([other.routine.id]);
    await request(app.getHttpServer()).get(`/api/portal/sala/training-context?personId=${f.person.id}`).set('Cookie', other.cookie).expect(400);
    const weekly = { ...f.body, allowFuture: true };
    await create(f, { ...weekly, date: '2026-09-07' }).expect(201);
    await create(f, { ...weekly, date: '2026-10-12' }).expect(201);
    await create(f, { ...weekly, date: '2026-10-15' }).expect(400);
    await create(f, { ...weekly, date: '2026-11-09' }).expect(400);
    const body = { ...weekly, routineId: second.id, routineDayId: second.days[0]!.id, exercises: second.days[0]!.exercises.map(e => ({ id: e.id, weightKg: '35' })) };
    await create(f, { ...body, date: '2026-10-14' }).expect(400);
    await create(f, { ...body, date: '2026-10-15' }).expect(201);
    await create(f, { ...body, date: '2026-11-01' }).expect(400);
    await create(other, { ...body, date: '2026-10-15' }).expect(409);
    const simultaneous = await Promise.all([create(f, { ...body, date: '2026-10-19' }), create(f, { ...body, date: '2026-10-20' })]);
    expect(simultaneous.map(r => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(4);
  });

  it('reads the current catalog video in every owned routine version while leaving weights and snapshots untouched', async () => {
    const f = await fixture();
    const other = await fixture();
    const current = f.routine;
    const day = current.days[0]!;
    const future = await sala.replaceRoutine({
      effectiveFrom: '2026-11-01', personId: f.person.id, salaParticipationId: f.participation.id,
      days: [{ exercises: [{ exerciseDefinitionId: f.a.id }] }],
    });
    const path = '/api/portal/sala/training-context';
    const getContext = (cookie: string) => request(app.getHttpServer()).get(path).set('Cookie', cookie).expect(200);
    const firstUrl = 'https://www.youtube.com/watch?v=Ab_cD-12345';
    const nextUrl = 'https://www.youtube.com/watch?v=XY_zA-67890';
    await sala.updateExerciseDefinition(f.a.id, { name: f.a.name, youtubeVideoUrl: 'https://www.youtube.com/shorts/Ab_cD-12345' });

    const saved = (await create(f).expect(201)).body.data;
    for (const exercise of saved.exercises) expect(exercise).not.toHaveProperty('youtubeVideoUrl');
    await request(app.getHttpServer()).put(`/api/portal/sala/routines/${current.id}/days/${day.id}/weights`)
      .set('Cookie', f.cookie).set('x-csrf-token', f.csrf)
      .send({ changes: [{ id: day.exercises[0]!.id, weekNumber: 1, weightKg: '50', previousWeightKg: null }] })
      .expect(200);
    const readWeights = () => prisma.salaRoutineWeight.findMany({ where: { routineId: current.id }, orderBy: { id: 'asc' } });
    const readSnapshots = () => prisma.salaTrainingRecordExercise.findMany({ where: { recordId: saved.id }, orderBy: { position: 'asc' } });
    const weights = await readWeights(), snapshots = await readSnapshots();
    expect(weights[0]?.weightKg?.toString()).toBe('50');
    for (const exercise of snapshots) expect(exercise).not.toHaveProperty('youtubeVideoUrl');

    async function expectVideo(url: string | null) {
      const { data } = (await getContext(f.cookie)).body;
      expect(data.routines.map((routine: { id: string }) => routine.id)).toEqual([current.id, future.id]);
      expect(data.routines[0].days[0].exercises.map((exercise: { youtubeVideoUrl: string | null }) => exercise.youtubeVideoUrl))
        .toEqual([url, null, url]);
      expect(data.routines[1].days[0].exercises[0].youtubeVideoUrl).toBe(url);
      expect(data.routine).toMatchObject({ id: current.id, days: [{ exercises: [
        { id: day.exercises[0]!.id, youtubeVideoUrl: url, lastWeightKg: '32.5' },
        { id: day.exercises[1]!.id, youtubeVideoUrl: null },
        { id: day.exercises[2]!.id, youtubeVideoUrl: url },
      ] }] });
    }
    await expectVideo(firstUrl);
    await request(app.getHttpServer()).get(path).expect(401);
    const otherContext = (await getContext(other.cookie)).body.data;
    expect(otherContext.routines.map((routine: { id: string }) => routine.id)).toEqual([other.routine.id]);
    expect(otherContext.routine.id).toBe(other.routine.id);
    await request(app.getHttpServer()).get(path).set('Cookie', other.cookie).query({ personId: f.person.id }).expect(400);

    await sala.updateExerciseDefinition(f.a.id, { name: f.a.name, youtubeVideoUrl: 'https://youtu.be/XY_zA-67890' });
    await expectVideo(nextUrl);
    await sala.updateExerciseDefinition(f.a.id, { name: f.a.name, youtubeVideoUrl: null });
    await expectVideo(null);
    expect(await readWeights()).toEqual(weights);
    expect(await readSnapshots()).toEqual(snapshots);

    await prisma.portalCredential.update({ where: { personId: f.person.id }, data: { mustChangePin: true } });
    await request(app.getHttpServer()).get(path).set('Cookie', f.cookie).expect(403);
  });

  it('stores distinct decimal/null/zero weights and immutable prescriptions without changing Sala operations', async () => {
    const f = await fixture();
    const before = await Promise.all([prisma.salaOccurrence.findMany(), prisma.oneOffReservation.findMany(), prisma.fixedSalaBooking.findMany(), prisma.salaPayment.findMany(), prisma.salaParticipation.findUnique({ where: { id: f.participation.id } }), prisma.salaConfiguration.findMany()]);
    f.body.exercises[0]!.weightKg = '32,5'; f.body.exercises[1]!.weightKg = '0';
    const response = await create(f).expect(201);
    expect(response.body.data).not.toHaveProperty('personId');
    expect(response.body.data.exercises.map((e: { weightKg: string | null }) => e.weightKg)).toEqual(['32.5', '0', null]);
    expect(response.body.data.exercises[0]).toMatchObject({ exerciseName: f.a.name, load: '30 kg', series: '3', repetitions: '10', rest: '60 s', notes: 'Controlado' });
    expect(await Promise.all([prisma.salaOccurrence.findMany(), prisma.oneOffReservation.findMany(), prisma.fixedSalaBooking.findMany(), prisma.salaPayment.findMany(), prisma.salaParticipation.findUnique({ where: { id: f.participation.id } }), prisma.salaConfiguration.findMany()])).toEqual(before);
    // An earlier saved training on the same date is also a previous record;
    // later training dates and other owners must never supply the hint.
    const sameDate = await training.context(f.person.id, f.body.date);
    expect(sameDate.routine!.days[0]!.exercises.map(entry => entry.lastWeightKg)).toEqual(['32.5', '0', '32.5']);
    const earlierDate = await training.context(f.person.id, '2026-10-19');
    expect(earlierDate.routine!.days[0]!.exercises.every(entry => entry.lastWeightKg === null)).toBe(true);
    const saved = await prisma.salaTrainingRecord.findUniqueOrThrow({ where: { id: response.body.data.id }, include: { exercises: true } });
    await expect(prisma.salaTrainingRecordExercise.update({ where: { id: saved.exercises[0]!.id }, data: { weightKg: new Prisma.Decimal(-1) } })).rejects.toThrow();
    expect((await training.detail(f.person.id, saved.id)).exercises[0]!.weightKg).toBe('32.5');
  });
  it('rejects duplicates, including concurrent requests, and exposes the existing owned record', async () => {
    const f = await fixture(); const responses = await Promise.all([create(f), create(f, { ...f.body, date: '2026-10-25' })]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
    expect(responses.find(r => r.status === 409)!.body).toMatchObject({ code: 'TRAINING_DUPLICATE', details: { recordId: responses.find(r => r.status === 201)!.body.data.id } });
    expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(1);
    const duplicate = await create(f, { ...f.body, date: '2026-10-24' }).expect(409);
    expect(duplicate.body).toMatchObject({ code: 'TRAINING_DUPLICATE', details: { recordId: responses.find(r => r.status === 201)!.body.data.id } });
    const winnerDate = responses.find(r => r.status === 201)!.body.data.date as string;
    await expect(prisma.salaTrainingRecord.create({ data: { personId: f.person.id, routineId: f.body.routineId, routineDayId: f.body.routineDayId, date: new Date(winnerDate), dayPosition: 1 } })).rejects.toMatchObject({ code: 'P2002' });
  });
  it('uses one calendar week across month/year boundaries and allows the next week', async () => {
    const f = await fixture();
    await prisma.routine.update({ where: { id: f.routine.id }, data: { createdAt: new Date('2025-12-15T12:00:00Z'), effectiveFrom: new Date('2025-12-15') } });
    jest.spyOn(training as unknown as { today(): string }, 'today').mockReturnValue('2026-01-05');
    const saved = (await create(f, { ...f.body, date: '2025-12-31' }).expect(201)).body.data;
    const duplicate = await create(f, { ...f.body, date: '2026-01-04' }).expect(409);
    expect(duplicate.body).toMatchObject({ code: 'TRAINING_DUPLICATE', details: { recordId: saved.id } });
    await create(f, { ...f.body, date: '2026-01-05' }).expect(201);
    expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(2);
  });
  it.each(['2026-10-27', '2026-10-18', '2026-02-30'])('rejects invalid date %s with no partial record', async date => {
    const f = await fixture(); await create(f, { ...f.body, date }).expect(400);
    expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(0);
    expect(await prisma.salaTrainingRecordExercise.count({ where: { record: { personId: f.person.id } } })).toBe(0);
  });
  it('uses the operational assignment date, rather than the UTC date', async () => {
    expect(trainingOperationalDate(new Date('2026-10-20T02:00:00Z'))).toBe('2026-10-19');
    const f = await fixture(); await create(f, { ...f.body, date: '2026-10-19' }).expect(201);
  });
  it.each(['-1', '1e3', '12kg', '', '1,2,3', 'NaN'])('rejects malformed weight %s', async weightKg => {
    const f = await fixture(); f.body.exercises[0]!.weightKg = weightKg; await create(f).expect(400);
    expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(0);
  });
  it('requires at least one weight and exact entry membership, independently of catalog identity', async () => {
    const f = await fixture();
    await create(f, { ...f.body, exercises: f.body.exercises.map(e => ({ ...e, weightKg: null })) }).expect(400);
    await create(f, { ...f.body, routineDayId: randomUUID() }).expect(400);
    await create(f, { ...f.body, exercises: [{ id: randomUUID(), weightKg: '20' }, ...f.body.exercises.slice(1)] }).expect(400);
    await create(f, { ...f.body, exercises: [f.body.exercises[0]!, f.body.exercises[0]!, f.body.exercises[2]!] }).expect(400);
    expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(0);
  });
  it('checks session, CSRF, Portal readiness and owner for reads/corrections', async () => {
    const f = await fixture(), other = await fixture(); const saved = (await create(f).expect(201)).body.data;
    await request(app.getHttpServer()).post('/api/portal/sala/training-records').set('Cookie', f.cookie).send(f.body).expect(403);
    await request(app.getHttpServer()).get('/api/portal/sala/training-records').expect(401);
    await request(app.getHttpServer()).get(`/api/portal/sala/training-records/${saved.id}`).set('Cookie', other.cookie).expect(404);
    await request(app.getHttpServer()).post(`/api/portal/sala/training-records/${saved.id}/correct`).set('Cookie', other.cookie).set('x-csrf-token', other.csrf).send({ exercises: saved.exercises.map((e: { id: string }) => ({ id: e.id, weightKg: '50' })) }).expect(404);
    await create(other, f.body).expect(409);
    await prisma.portalCredential.update({ where: { personId: f.person.id }, data: { mustChangePin: true } });
    await request(app.getHttpServer()).get('/api/portal/sala/training-records').set('Cookie', f.cookie).expect(403);
    expect((await training.detail(f.person.id, saved.id)).exercises[0]!.weightKg).toBe('32.5');
  });
  it('snapshots blocks and preserves them after replacement and weight correction', async () => {
    const f = await fixture();
    const grouped = await sala.replaceRoutine({ effectiveFrom: '2026-10-19', personId: f.person.id, salaParticipationId: f.participation.id, days: [{ name: 'Bloques', exercises: [1, 1, 2].map((blockPosition, i) => ({ exerciseDefinitionId: i === 1 ? f.b.id : f.a.id, blockPosition, series: blockPosition === 1 ? '4' : '3', load: '20 kg' })) }] });
    await prisma.routine.update({ where: { id: grouped.id }, data: { createdAt: new Date('2026-10-20T02:00:00Z') } });
    const context = await training.context(f.person.id, f.body.date);
    expect(context.routine!.days[0]!.exercises.map(e => e.blockPosition)).toEqual([1, 1, 2]);
    const body = { ...f.body, routineId: grouped.id, routineDayId: grouped.days[0]!.id, exercises: grouped.days[0]!.exercises.map((e, i) => ({ id: e.id, weightKg: i === 2 ? null : '30' })) };
    const saved = (await create(f, body).expect(201)).body.data;
    expect(saved.exercises.map((e: { blockPosition: number }) => e.blockPosition)).toEqual([1, 1, 2]);
    await sala.replaceRoutine({ effectiveFrom: '2026-10-19', personId: f.person.id, salaParticipationId: f.participation.id, days: [{ exercises: [{ exerciseDefinitionId: f.b.id }] }] });
    expect(await training.detail(f.person.id, saved.id)).toEqual(saved);
    const old = await training.detail(f.person.id, saved.id);
    const correction = await request(app.getHttpServer()).post(`/api/portal/sala/training-records/${old.id}/correct`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send({ exercises: old.exercises.map(e => ({ id: e.id, weightKg: '42' })) }).expect(200);
    expect(correction.body.data.exercises).toEqual(saved.exercises.map((e: object) => ({ ...e, weightKg: '42' })));
    const month = await training.listMonth(f.person.id, '2026-10');
    expect(month).toEqual([correction.body.data]);
    const legacy = await prisma.routineExercise.findMany({ where: { routineDayId: f.routine.days[0]!.id } });
    expect(legacy.every(e => e.blockPosition === null)).toBe(true);
  });
  it('preserves snapshots after catalog edits/retirement/replacement and corrects only saved weights', async () => {
    const f = await fixture(); const saved = (await create(f).expect(201)).body.data;
    await sala.updateExerciseDefinition(f.a.id, { name: 'Press actualizado' });
    await sala.retireExerciseDefinition(f.a.id, true);
    const replacement = await sala.replaceRoutine({ effectiveFrom: '2026-10-19', personId: f.person.id, salaParticipationId: f.participation.id, days: [{ exercises: [{ exerciseDefinitionId: f.b.id, load: '35 kg' }] }] });
    await create(f, { ...f.body, date: '2026-10-21' }).expect(409);
    const old = await training.detail(f.person.id, saved.id); expect(old).toEqual(saved);
    const correction = { exercises: old.exercises.map(e => ({ id: e.id, weightKg: e.position === 1 ? '40.25' : e.weightKg })) };
    const corrected = await request(app.getHttpServer()).post(`/api/portal/sala/training-records/${old.id}/correct`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send(correction).expect(200);
    expect(corrected.body.data.createdAt).toBe(saved.createdAt); expect(corrected.body.data.date).toBe(saved.date); expect(corrected.body.data.updatedAt).not.toBe(saved.updatedAt);
    expect(corrected.body.data.exercises[0]).toEqual({ ...saved.exercises[0], weightKg: '40.25' });
    expect(await prisma.routine.findUnique({ where: { id: replacement.id } })).toMatchObject({ status: 'ACTIVE' });
    const context = await training.context(f.person.id, '2026-10-21'); expect(context.routine!.days[0]!.exercises[0]!.lastWeightKg).toBe('22');
    await request(app.getHttpServer()).post(`/api/portal/sala/training-records/${old.id}/correct`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send({ ...correction, date: '2026-10-21' }).expect(400);
    const invalid = { exercises: correction.exercises.map((e, i) => i === 1 ? { ...e, id: randomUUID() } : { ...e, weightKg: '60' }) };
    await request(app.getHttpServer()).post(`/api/portal/sala/training-records/${old.id}/correct`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send(invalid).expect(400);
    expect((await training.detail(f.person.id, saved.id)).exercises[0]!.weightKg).toBe('40.25');
  });
  it('rolls back every corrected weight if persistence fails after an earlier entry was updated', async () => {
    const f = await fixture(); const saved = (await create(f).expect(201)).body.data;
    const secondId = saved.exercises[1].id as string;
    // A scoped fault inside the isolated DB exercises the real transaction, without
    // adding a test-only failure switch to production code.
    const constraint = Prisma.raw('"training_test_correction_rollback"');
    await prisma.$executeRaw(Prisma.sql`ALTER TABLE sala_training_record_exercises ADD CONSTRAINT ${constraint} CHECK (id <> ${Prisma.raw("'" + secondId + "'::uuid")} OR weight_kg <> 99)`);
    try {
      await request(app.getHttpServer()).post(`/api/portal/sala/training-records/${saved.id}/correct`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send({ exercises: saved.exercises.map((entry: { id: string }, index: number) => ({ id: entry.id, weightKg: index === 1 ? '99' : '40' })) }).expect(500);
      expect(await training.detail(f.person.id, saved.id)).toEqual(saved);
    } finally {
      await prisma.$executeRaw(Prisma.sql`ALTER TABLE sala_training_record_exercises DROP CONSTRAINT ${constraint}`);
    }
  });
  it('allows clearing weights on correction without deleting the original training', async () => {
    const f = await fixture(); const saved = (await create(f).expect(201)).body.data;
    const corrected = await request(app.getHttpServer()).post(`/api/portal/sala/training-records/${saved.id}/correct`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send({ exercises: saved.exercises.map((entry: { id: string }) => ({ id: entry.id, weightKg: null })) }).expect(200);
    expect(corrected.body.data.exercises.every((entry: { weightKg: string | null }) => entry.weightKg === null)).toBe(true);
    expect(corrected.body.data.createdAt).toBe(saved.createdAt);
    expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(1);
  });
  it('keeps multiple legacy weekly records intact and returns corrected values to Management', async () => {
    const f = await fixture();
    const original = await training.create(f.person.id, f.body);
    const legacy = await prisma.salaTrainingRecord.create({ data: {
      personId: f.person.id, routineId: original.routineId, routineDayId: original.routineDayId,
      date: new Date('2026-10-22'), dayName: original.dayName, dayPosition: original.dayPosition,
      exercises: { create: original.exercises.map(({ id: _id, weightKg, ...snapshot }) => { void _id; return { ...snapshot, weightKg }; }) },
    }, include: { exercises: true } });
    const duplicate = await create(f, { ...f.body, date: '2026-10-23' }).expect(409);
    expect(duplicate.body).toMatchObject({ code: 'TRAINING_DUPLICATE', details: { recordId: legacy.id } });
    const corrected = await training.correct(f.person.id, original.id, { exercises: original.exercises.map((e, i) => ({ id: e.id, weightKg: i ? e.weightKg : '45' })) });
    expect(corrected.exercises.slice(1)).toEqual(original.exercises.slice(1));
    expect(corrected).toMatchObject({ id: original.id, date: original.date, createdAt: original.createdAt });
    const cookie = await internal(Role.PROFESSOR);
    const management = await request(app.getHttpServer()).get(`/api/sala/people/${f.person.id}/training-records/${original.id}`).set('Cookie', cookie).expect(200);
    expect(management.body.data).toEqual(corrected);
    expect(await prisma.salaTrainingRecord.findUnique({ where: { id: legacy.id }, include: { exercises: true } })).toEqual(legacy);
    expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(2);
  });
  it('resolves operational validity independently of compatibility status and serializes replacement races', async () => {
    const f = await fixture();
    const race = await Promise.allSettled([training.create(f.person.id, f.body), sala.replaceRoutine({ effectiveFrom: '2026-10-19', personId: f.person.id, salaParticipationId: f.participation.id, days: [{ exercises: [{ exerciseDefinitionId: f.b.id }] }] })]);
    expect(race[1]!.status).toBe('fulfilled');
    if (race[0]!.status === 'rejected') expect(race[0]!.reason.getResponse()).toMatchObject({ code: 'TRAINING_ROUTINE_CHANGED' });
    const records = await prisma.salaTrainingRecord.findMany({ where: { personId: f.person.id }, include: { exercises: true } });
    for (const record of records) { expect(record.routineId).toBe(f.routine.id); expect(record.exercises).toHaveLength(3); }
    await prisma.routine.updateMany({ where: { personId: f.person.id }, data: { status: 'HISTORICAL' } });
    const latest = await prisma.routine.findFirstOrThrow({ where: { personId: f.person.id }, orderBy: { version: 'desc' } });
    expect(latest.version).toBe(2);
    expect((await training.context(f.person.id)).routine?.id).toBe(latest.id); // Compatibility status does not determine operational validity.
  });
  it('returns every monthly snapshot, including different versions and repeated entries, without pagination or other owners', async () => {
    const f = await fixture(), other = await fixture();
    const saved = (await create(f).expect(201)).body.data;
    await create(other).expect(201);
    // More than the maximum page size. The existing DATE is a UTC container:
    // October 1 must remain October 1, even though its UTC midnight is September in Argentina.
    for (let index = 0; index < 61; index++) {
      await prisma.salaTrainingRecord.create({ data: {
        personId: f.person.id, routineId: f.routine.id, routineDayId: randomUUID(),
        date: new Date(`2026-10-${String(index % 31 + 1).padStart(2, '0')}T00:00:00Z`),
        dayPosition: index + 2, dayName: 'Histórico sintético',
        exercises: { create: [{ routineExerciseId: randomUUID(), exerciseDefinitionId: f.a.id, exerciseName: 'Nombre histórico', position: 1, blockPosition: 2, notes: 'Indicación original', weightKg: '12.5' }] },
      } });
    }
    for (const date of ['2026-09-30', '2026-11-01']) {
      await prisma.salaTrainingRecord.create({ data: { personId: f.person.id, routineId: f.routine.id, routineDayId: randomUUID(), date: new Date(date), dayPosition: 1 } });
    }
    await prisma.routine.updateMany({ where: { personId: f.person.id }, data: { status: 'HISTORICAL' } });
    const before = await prisma.salaTrainingRecord.findMany({ where: { personId: f.person.id }, include: { exercises: true }, orderBy: { id: 'asc' } });
    const response = await request(app.getHttpServer()).get('/api/portal/sala/training-records/month?month=2026-10').set('Cookie', f.cookie).expect(200);
    expect(response.body.data).toHaveLength(62);
    expect(response.body.data.find((r: { id: string }) => r.id === saved.id)).toEqual(saved);
    expect(response.body.data[0].date).toBe('2026-10-01');
    expect(response.body.data.at(-1).date).toBe('2026-10-31');
    expect(response.body.data[0].exercises[0]).toMatchObject({ exerciseName: 'Nombre histórico', blockPosition: 2, notes: 'Indicación original', weightKg: '12.5' });
    expect(response.body).not.toHaveProperty('meta');
    expect(await prisma.salaTrainingRecord.findMany({ where: { personId: f.person.id }, include: { exercises: true }, orderBy: { id: 'asc' } })).toEqual(before);
    const own = await request(app.getHttpServer()).get('/api/portal/sala/training-records/month?month=2026-10').set('Cookie', other.cookie).expect(200);
    expect(own.body.data).toHaveLength(1);
    await request(app.getHttpServer()).get('/api/portal/sala/training-records/month?month=2026-10').expect(401);
    await request(app.getHttpServer()).get(`/api/portal/sala/training-records/month?month=2026-10&personId=${f.person.id}`).set('Cookie', other.cookie).expect(400);
    const empty = await request(app.getHttpServer()).get('/api/portal/sala/training-records/month?month=2026-08').set('Cookie', f.cookie).expect(200);
    expect(empty.body.data).toEqual([]);
  });
  it.each(['', '2026-00', '2026-13', '26-10', '2026-1', '0000-01', '2026-10-01'])('rejects invalid monthly query %s', async month => {
    const f = await fixture();
    await request(app.getHttpServer()).get(`/api/portal/sala/training-records/month?month=${month}`).set('Cookie', f.cookie).expect(400);
    expect(await prisma.salaTrainingRecord.count({ where: { personId: f.person.id } })).toBe(0);
  });
  it('paginates newest dates, loads details separately, and uses the existing read permission', async () => {
    const f = await fixture(); await create(f).expect(201); await create(f, { ...f.body, date: '2026-10-26' }).expect(201);
    const listed = await request(app.getHttpServer()).get('/api/portal/sala/training-records?pageSize=1').set('Cookie', f.cookie).expect(200);
    expect(listed.body.meta).toMatchObject({ total: 2, totalPages: 2, page: 1 }); expect(listed.body.data[0].date).toBe('2026-10-26'); expect(listed.body.data[0]).not.toHaveProperty('exercises');
    const second = await request(app.getHttpServer()).get('/api/portal/sala/training-records?pageSize=1&page=2').set('Cookie', f.cookie).expect(200); expect(second.body.data[0].date).toBe('2026-10-20');
    for (const role of [Role.PROFESSOR, Role.ADMINISTRATIVE]) {
      const cookie = await internal(role);
      await request(app.getHttpServer()).get(`/api/sala/people/${f.person.id}/training-records`).set('Cookie', cookie).expect(200);
      await request(app.getHttpServer()).get(`/api/sala/people/${f.person.id}/training-records/month?month=2026-10`).set('Cookie', cookie).expect(200);
      await request(app.getHttpServer()).get(`/api/sala/people/${f.person.id}/training-records/${listed.body.data[0].id}`).set('Cookie', cookie).expect(200);
    }
    const denied = await internal(Role.KINESIOLOGIST);
    await request(app.getHttpServer()).get(`/api/sala/people/${f.person.id}/training-records`).set('Cookie', denied).expect(403);
    await request(app.getHttpServer()).get(`/api/sala/people/${f.person.id}/training-records/month?month=2026-10`).set('Cookie', denied).expect(403);
    await request(app.getHttpServer()).get(`/api/sala/people/${f.person.id}/training-records/${listed.body.data[0].id}`).set('Cookie', denied).expect(403);
  });
});

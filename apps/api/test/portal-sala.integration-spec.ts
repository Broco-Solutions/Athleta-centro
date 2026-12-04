import { randomUUID } from 'node:crypto';
import { HealthDeclarationService } from '../src/sala/health-declaration/health-declaration.service';
import { currentHealthDocument } from '../src/sala/health-declaration/health-document';
import cookieParser from 'cookie-parser';
import * as argon2 from 'argon2';
import request from 'supertest';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Role, type SalaWeekday } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { InternalUserService } from '../src/team/internal-user.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { AuthService } from '../src/auth/auth.service';
import { AuthRateLimitService } from '../src/auth/auth-rate-limit.service';
import { PortalService } from '../src/portal/portal.service';
import { SalaService } from '../src/sala/sala.service';

describe('Portal Sala services from the current plan', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let users: InternalUserService;
  let sala: SalaService;
  let personId: string;
  let professorId: string;
  let planId: string;
  let windowId: string;
  let serviceIds: string[] = [];
  let exerciseDefinitionIds: string[] = [];
  let paymentMethodId: string;
  let physicalTestIds: string[] = [];
  let reservationNow: jest.SpyInstance<Date, []>;
  let operationalDate: jest.SpyInstance<string, []>;

  beforeEach(() => {
    // Keep unrelated fixture requests from accumulating against the same test IP.
    app.get(AuthRateLimitService)['generalBuckets'].clear();
    // A local seam controls only Portal's date rules, leaving sessions and timers alone.
    operationalDate = jest.spyOn(app.get(PortalService) as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-16');
    reservationNow = jest.spyOn(app.get(PortalService) as unknown as { reservationNow(): Date }, 'reservationNow').mockImplementation(() => new Date(`${operationalDate.getMockImplementation()?.()}T11:00:00Z`));
  });

  beforeAll(async () => {
    app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.setGlobalPrefix('api');
    await app.init();
    prisma = app.get(PrismaService);
    users = app.get(InternalUserService);
    sala = app.get(SalaService);
  });
  afterEach(async () => {
    jest.useRealTimers();
    operationalDate.mockRestore();
    reservationNow.mockRestore();
    if (personId) {
      await prisma.salaAnnouncementResponse.deleteMany({ where: { personId } });
      await prisma.salaOccurrence.deleteMany({ where: { personId } });
      await prisma.salaPaymentReversal.deleteMany({ where: { payment: { personId } } });
      await prisma.salaPayment.deleteMany({ where: { personId } });
      await prisma.oneOffReservation.deleteMany({ where: { personId } });
      await prisma.fixedSalaBooking.deleteMany({ where: { personId } });
      await prisma.session.deleteMany({ where: { personId } });
      await prisma.salaCharge.deleteMany({ where: { personId } });
      await prisma.salaTrainingRecord.deleteMany({ where: { personId } });
      await prisma.salaRoutineWeight.deleteMany({ where: { day: { routine: { personId } } } });
      await prisma.routine.deleteMany({ where: { personId } });
      await prisma.onlineStudent.deleteMany({ where: { personId } });
      await prisma.physicalTestResult.deleteMany({ where: { evaluation: { personId } } });
      await prisma.physicalEvaluation.deleteMany({ where: { personId } });
      await prisma.salaParticipation.deleteMany({ where: { personId } });
      await prisma.healthDeclaration.deleteMany({ where: { personId } });
      await prisma.portalCredential.deleteMany({ where: { personId } });
      await prisma.person.deleteMany({ where: { id: personId } });
    }
    await prisma.exerciseDefinition.deleteMany({ where: { id: { in: exerciseDefinitionIds } } });
    exerciseDefinitionIds = [];
    await prisma.physicalTestDefinition.deleteMany({ where: { id: { in: physicalTestIds } } });
    physicalTestIds = [];
    if (paymentMethodId) await prisma.paymentMethod.deleteMany({ where: { id: paymentMethodId } });
    if (planId) await prisma.salaPlan.deleteMany({ where: { id: planId } });
    await prisma.salaServiceType.deleteMany({ where: { id: { in: serviceIds } } });
    if (windowId) await prisma.salaScheduleSlot.deleteMany({ where: { id: windowId } });
    if (professorId) {
      await prisma.salaAnnouncement.deleteMany({ where: { createdById: professorId } });
      await prisma.session.deleteMany({ where: { internalUserId: professorId } });
      await prisma.internalCredential.deleteMany({ where: { internalUserId: professorId } });
      await prisma.internalUserRole.deleteMany({ where: { internalUserId: professorId } });
      await prisma.internalUser.deleteMany({ where: { id: professorId } });
    }
  });
  afterAll(() => app.close());

  async function fixture(date = '2026-10-20', withReplacement = false, isOnline = false) {
    const suffix = crypto.randomUUID();
    const professor = await users.create({ firstName: 'Portal', lastName: 'Profesor', email: `portal-sala-${suffix}@test.local`, roles: [Role.PROFESSOR] });
    professorId = professor.id;
    const muscle = await sala.createServiceType({ name: 'Musculación', durationMinutes: 60 });
    const calisthenics = await sala.createServiceType({ name: 'Calistenia', durationMinutes: 60 });
    serviceIds = [muscle.id, calisthenics.id];
    const plan = isOnline ? null : await sala.createPlan({ name: `Plan Base ${suffix}`, monthlyAmount: 20000, weeklySessions: 5, serviceTypeIds: [muscle.id] });
    planId = plan?.id ?? '';
    const dni = `${Date.now()}`.slice(-8);
    const person = await prisma.person.create({ data: { firstName: 'Portal', lastName: 'Alumno sintético', dni, normalizedDni: dni, phone: '3515550000', birthDate: new Date('1990-01-01'), portalCredential: { create: { pinHash: await argon2.hash('1111', { type: argon2.argon2id }), mustChangePin: false } } } });
    personId = person.id;
    await app.get(HealthDeclarationService).submit(person, {
      documentVersion: currentHealthDocument()!.version, personal: { emergencyContactName: 'Contacto sintético', emergencyContactPhone: '0000000000' }, activity: {}, kinesiology: {}, answers: Object.fromEntries(currentHealthDocument()!.questions.map(question => [question.id, { answer: 'NOT_DISCLOSED' as const }])), confirmed: true,
      consents: { physicalActivity: true, truthfulness: true, emergenciesAndPrivacy: true, healthDataProcessing: true, kinesiology: false, manualEvaluation: false, therapeuticExercise: false, manualTherapy: false, physicalAgents: false, dryNeedling: false, taping: false, shareWithDoctors: false, shareWithClubs: false, clinicalImage: false, institutionalImage: false },
    });
    const participation = plan
      ? await sala.join({ personId: person.id, mainProfessorId: professor.id, planId: plan.id, startDate: '2020-01-01' })
      : await sala.enrollOnlineStudent({ dni }, { id: professor.id, roles: [Role.PROFESSOR] }).then(() => prisma.onlineStudent.findFirstOrThrow({ where: { personId: person.id } }));
    const day = new Date(`${date}T00:00:00.000Z`);
    const weekday = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'][day.getUTCDay()] as SalaWeekday;
    const window = await sala.createSlot({ weekday, startTime: '09:00', durationMinutes: 120, specificCapacity: 5 });
    windowId = window.id;
    await prisma.salaScheduleSlot.update({ where: { id: windowId }, data: { startsAt: new Date('2020-01-01') } });
    if (withReplacement) await enableReplacement(participation.id, date);
    const login = await request(app.getHttpServer()).post('/api/portal/auth/login').send({ dni, pin: '1111' }).expect(200);
    return { muscle, calisthenics, participation, cookie: login.headers['set-cookie'][0] as string, csrf: login.body.data.csrfToken as string,
      body: { date, startDate: date, scheduleSlotId: window.id, startTime: '09:00' } };
  }

  describe('Portal announcements', () => {
    const path = '/api/portal/sala/announcements';
    const input = { title: 'Encuentro de Sala', description: 'Una jornada para compartir', expiresOn: '2099-12-19', requiresParticipation: true };
    const portalAgent = (f: Awaited<ReturnType<typeof fixture>>) => request.agent(app.getHttpServer())
      .set('Cookie', f.cookie).set('x-csrf-token', f.csrf);

    it('lists only active publications without checking the fee and accepts students who joined later', async () => {
      const f = await fixture();
      const event = await sala.createAnnouncement({ ...input, eventDate: '2099-12-19', eventTime: '10:00' }, professorId);
      await prisma.salaAnnouncement.update({ where: { id: event.id }, data: { createdAt: new Date('2019-01-01') } });
      const info = await sala.createAnnouncement({ ...input, title: 'Horarios', requiresParticipation: false }, professorId);
      const withdrawn = await sala.createAnnouncement(input, professorId);
      await sala.withdrawAnnouncement(withdrawn.id);
      await prisma.salaAnnouncement.create({ data: { title: 'Vencida', description: input.description, expiresOn: new Date('2000-01-01'), createdById: professorId } });
      expect(await prisma.salaPayment.count({ where: { personId } })).toBe(0);
      const portal = portalAgent(f);
      expect((await portal.get(path).expect(200)).body.data).toEqual([
        { id: info.id, title: info.title, description: info.description, expiresOn: input.expiresOn, eventDate: null, eventTime: null, requiresParticipation: false, participates: null },
        { id: event.id, ...input, eventDate: '2099-12-19', eventTime: '10:00', participates: null },
      ]);
      await portal.put(path + '/' + event.id + '/response').send({ participates: true }).expect(200);
      await prisma.salaParticipation.update({ where: { id: f.participation.id }, data: { endDate: new Date() } });
      expect((await portal.get(path).expect(200)).body.data).toEqual([]);
      await portal.put(path + '/' + event.id + '/response').send({ participates: false }).expect(403);
      expect(await prisma.salaAnnouncementResponse.findFirst({ where: { announcementId: event.id } })).toMatchObject({ participates: true });
    });

    it('rejects exclusively online members for both listing and saving', async () => {
      const f = await fixture(undefined, false, true);
      const event = await sala.createAnnouncement(input, professorId);
      const portal = portalAgent(f);
      expect((await portal.get(path).expect(200)).body.data).toEqual([]);
      await portal.put(path + '/' + event.id + '/response').send({ participates: true }).expect(403);
      expect(await prisma.salaAnnouncementResponse.count({ where: { announcementId: event.id } })).toBe(0);
    });

    it('requires session, CSRF and an exact boolean; keeps one private response through both changes', async () => {
      const f = await fixture();
      const event = await sala.createAnnouncement(input, professorId);
      const url = path + '/' + event.id + '/response';
      await request(app.getHttpServer()).get(path).expect(401);
      await request(app.getHttpServer()).put(url).send({ participates: true }).expect(401);
      await request(app.getHttpServer()).put(url).set('Cookie', f.cookie).send({ participates: true }).expect(403);
      await request(app.getHttpServer()).put(url).set('Cookie', f.cookie).set('x-csrf-token', 'invalid').send({ participates: true }).expect(403);
      const portal = portalAgent(f);
      for (const body of [{}, { participates: 'false' }, { participates: 0 }, { participates: null }, { participates: true, personId: randomUUID() }]) {
        await portal.put(url).send(body).expect(400);
      }
      await portal.put(path + '/invalid/response').send({ participates: true }).expect(400);
      await portal.put(path + '/' + randomUUID() + '/response').send({ participates: true }).expect(404);
      const info = await sala.createAnnouncement({ ...input, requiresParticipation: false }, professorId);
      await portal.put(path + '/' + info.id + '/response').send({ participates: true }).expect(409);
      expect(await prisma.salaAnnouncementResponse.count({ where: { announcementId: event.id } })).toBe(0);
      const other = await prisma.person.create({ data: {
        firstName: 'Otra', lastName: 'Persona', dni: '40000777', normalizedDni: '40000777', phone: '0000000000', birthDate: new Date('1990-01-01'),
      } });
      try {
        await prisma.salaAnnouncementResponse.create({ data: { personId: other.id, announcementId: event.id, participates: true } });
        await expect(prisma.person.delete({ where: { id: other.id } })).rejects.toMatchObject({ code: 'P2003' });
        expect((await portal.get(path).expect(200)).body.data.find((item: { id: string }) => item.id === event.id).participates).toBeNull();
        for (const participates of [false, true, false, false]) {
          expect((await portal.put(url).send({ participates }).expect(200)).body.data).toEqual({ participates });
          expect((await portal.get(path).expect(200)).body.data.find((item: { id: string }) => item.id === event.id).participates).toBe(participates);
        }
        const stored = await prisma.salaAnnouncementResponse.findMany({ where: { announcementId: event.id, personId } });
        expect(stored).toEqual([expect.objectContaining({ participates: false })]);
      } finally {
        await prisma.salaAnnouncementResponse.deleteMany({ where: { personId: other.id } });
        await prisma.person.delete({ where: { id: other.id } });
      }
    });

    it('allows replies until Buenos Aires midnight and rejects later writes', async () => {
      const f = await fixture();
      const event = await sala.createAnnouncement(input, professorId);
      await prisma.salaAnnouncement.update({ where: { id: event.id }, data: { expiresOn: new Date('2026-12-19') } });
      const clock = jest.spyOn(sala as unknown as { todayOperational(now?: Date): string }, 'todayOperational');
      const portal = portalAgent(f);
      try {
        const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
        clock.mockReturnValue(formatter.format(new Date('2026-12-20T02:59:59Z')));
        expect((await portal.get(path).expect(200)).body.data).toEqual([expect.objectContaining({ id: event.id })]);
        const url = path + '/' + event.id + '/response';
        await portal.put(url).send({ participates: true }).expect(200);
        clock.mockReturnValue(formatter.format(new Date('2026-12-20T03:00:00Z')));
        expect((await portal.get(path).expect(200)).body.data).toEqual([]);
        await portal.put(url).send({ participates: false }).expect(409);
        expect(await prisma.salaAnnouncementResponse.findFirst({ where: { announcementId: event.id } })).toMatchObject({ participates: true });
      } finally {
        clock.mockRestore();
      }
    });

    it('serializes concurrent answers and withdrawal without duplicates or lost history', async () => {
      const f = await fixture();
      const event = await sala.createAnnouncement(input, professorId);
      const portal = portalAgent(f);
      const url = path + '/' + event.id + '/response';
      await Promise.all([
        portal.put(url).send({ participates: true }).expect(200),
        portal.put(url).send({ participates: false }).expect(200),
      ]);
      const before = await prisma.salaAnnouncementResponse.findFirstOrThrow({ where: { announcementId: event.id } });
      const [answer] = await Promise.all([
        portal.put(url).send({ participates: !before.participates }),
        sala.withdrawAnnouncement(event.id),
      ]);
      expect([200, 409]).toContain(answer.status);
      expect(await prisma.salaAnnouncementResponse.findMany({ where: { announcementId: event.id } }))
        .toEqual([expect.objectContaining({ participates: answer.status === 200 ? !before.participates : before.participates, createdAt: before.createdAt })]);
      await portal.put(url).send({ participates: false }).expect(409);
      expect((await portal.get(path).expect(200)).body.data).toEqual([]);
    });
  });

  async function enableReplacement(participationId: string, date: string, startTime = '09:00') {
    const booking = await prisma.fixedSalaBooking.create({ data: { personId, salaParticipationId: participationId, scheduleSlotId: windowId, startTime: new Date(`1970-01-01T${startTime}:00Z`), startDate: new Date(date), endDate: new Date(date), serviceDurationMinutes: 60 } });
    return sala.cancelFixedOccurrenceFromPortal(booking.id, personId, date, new Date(`${date}T00:00:00Z`));
  }
  it('keeps the existing PIN and session, the current routine and the next programming after both corrections', async () => {
    const f = await fixture();
    const clock = jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational').mockReturnValue('2026-10-16');
    const definition = await sala.createExerciseDefinition({ name: 'Movilidad sintética', requiresWeight: false });
    exerciseDefinitionIds = [definition.id];
    const days = [{ name: 'Movilidad', exercises: [{ exerciseDefinitionId: definition.id, blockPosition: 0, duration: '30' }] }];
    const active = await sala.replaceRoutine({ personId, salaParticipationId: f.participation.id, effectiveFrom: '2026-10-14', days });
    const scheduled = await sala.replaceRoutine({ personId, salaParticipationId: f.participation.id, effectiveFrom: '2026-11-02', days });
    const person = await prisma.person.findUniqueOrThrow({ where: { id: personId }, include: { portalCredential: true } });
    const actor = { id: professorId, roles: [Role.PROFESSOR] };
    const getSala = () => request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200);
    try {
      const online = await sala.changeStudentModality(personId, { sourceId: f.participation.id, modality: 'ONLINE' }, actor);
      expect((await getSala()).body.data).toMatchObject({ isOnline: true, validity: null, routine: { id: active.id, days: [{ exercises: [{ id: active.days[0]!.exercises[0]!.id, blockPosition: 0 }] }] } });
      await request(app.getHttpServer()).post('/api/portal/auth/login').send({ dni: person.dni, pin: '1111' }).expect(200);
      expect((await sala.listRoutines(personId, actor, online.sourceId)).map(r => [r.id, r.status])).toEqual([[scheduled.id, 'SCHEDULED'], [active.id, 'ACTIVE']]);
      const inPerson = await sala.changeStudentModality(personId, { sourceId: online.sourceId, modality: 'IN_PERSON', planId }, actor);
      expect((await getSala()).body.data).toMatchObject({ isOnline: false, routine: { id: active.id } });
      expect(await prisma.person.findUniqueOrThrow({ where: { id: personId }, include: { portalCredential: true } })).toEqual(person);
      expect(await prisma.routine.findUniqueOrThrow({ where: { id: scheduled.id } })).toMatchObject({ effectiveFrom: scheduled.effectiveFrom, version: scheduled.version, salaParticipationId: inPerson.sourceId, onlineStudentId: null });
      operationalDate.mockReturnValue('2026-11-02');
      expect((await getSala()).body.data.routine.id).toBe(scheduled.id);
    } finally { clock.mockRestore(); }
  });

  it('returns all physical results chronologically with only the Portal projection', async () => {
    const f = await fixture();
    const a = await sala.createPhysicalTest({ name: `Fuerza-${personId}`, type: 'STRENGTH' });
    const b = await sala.createPhysicalTest({ name: `Movilidad-${personId}`, type: 'MOBILITY' });
    physicalTestIds = [a.id, b.id];
    for (const date of ['2026-10-01', '2026-08-01', '2026-09-01']) await sala.createPhysicalEvaluation({ personId, salaParticipationId: f.participation.id, professorId, evaluationDate: date, observation: 'Nota interna del Profesor', results: [{ testDefinitionId: a.id, resultText: '80 kg' }, { testDefinitionId: a.id, resultText: '85 kg' }, { testDefinitionId: b.id, resultText: '35°' }] }, professorId);
    // No arbitrary twenty-evaluation truncation.
    for (let index = 0; index < 20; index++) await sala.createPhysicalEvaluation({ personId, salaParticipationId: f.participation.id, professorId, evaluationDate: '2026-10-14', results: [{ testDefinitionId: a.id, resultText: '90 kg' }] }, professorId);
    await sala.retirePhysicalTest(a.id);
    const response = await request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200);
    const evaluations = response.body.data.evaluations;
    expect(evaluations).toHaveLength(23);
    expect(evaluations.slice(0, 3).map((item: { evaluationDate: string }) => item.evaluationDate.slice(0, 10))).toEqual(['2026-08-01', '2026-09-01', '2026-10-01']);
    expect(evaluations[0].results).toHaveLength(3);
    expect(evaluations[0].results).toEqual(expect.arrayContaining([expect.objectContaining({ resultText: '80 kg', testDefinition: { id: a.id, name: a.name } }), expect.objectContaining({ resultText: '35°', testDefinition: { id: b.id, name: b.name } })]));
    for (const evaluation of evaluations) {
      expect(Object.keys(evaluation).sort()).toEqual(['evaluationDate', 'id', 'results']);
      for (const result of evaluation.results) expect(Object.keys(result).sort()).toEqual(['resultText', 'testDefinition']);
    }
    for (const forbidden of ['observation', 'createdBy', 'professorId', 'Nota interna del Profesor']) expect(JSON.stringify(evaluations)).not.toContain(forbidden);
  });

  it('returns exercise definitions and all routine details in persisted position order', async () => {
    const f = await fixture();
    const squat = await sala.createExerciseDefinition({ name: `Sentadilla ${crypto.randomUUID()}`, primaryMuscle: 'Cuádriceps', description: 'Descenso controlado' });
    exerciseDefinitionIds.push(squat.id);
    const plank = await sala.createExerciseDefinition({ name: `Plancha ${crypto.randomUUID()}`, primaryMuscle: 'Abdominales' });
    exerciseDefinitionIds.push(plank.id);
    const timed = { exerciseDefinitionId: plank.id, series: '3', duration: '45 s', rest: '30 s' };
    const repetitions = { exerciseDefinitionId: squat.id, series: '3', repetitions: '10', load: '40 kg', rest: '60 s', notes: 'Controlar técnica' };
    const routine = await sala.replaceRoutine({ effectiveFrom: '2026-10-16', personId, salaParticipationId: f.participation.id, days: [
      { name: 'Día 2', exercises: [timed] },
      { name: 'Día 1', exercises: [timed, repetitions] },
    ] });
    // Persist an order different from insertion order for both days and exercises.
    await prisma.routineDay.update({ where: { id: routine.days[0]!.id }, data: { position: 3 } });
    await prisma.routineExercise.update({ where: { id: routine.days[1]!.exercises[0]!.id }, data: { position: 3 } });

    const portal = await request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200);
    expect(portal.body.data.routine).toMatchObject({ id: routine.id, status: 'ACTIVE', days: [
      { name: 'Día 1', position: 2, exercises: [
        { position: 2, exerciseDefinition: { name: squat.name, description: 'Descenso controlado' }, series: '3', repetitions: '10', duration: null, load: '40 kg', rest: '60 s', notes: 'Controlar técnica' },
        { position: 3, exerciseDefinition: { name: plank.name, description: null }, series: '3', repetitions: null, duration: '45 s', load: null, rest: '30 s', notes: null },
      ] },
      { name: 'Día 2', position: 3, exercises: [
        { position: 1, exerciseDefinition: { name: plank.name, description: null }, series: '3', duration: '45 s', rest: '30 s' },
      ] },
    ] });
  });

  async function payment(date: string) {
    const method = await prisma.paymentMethod.create({ data: { name: `Portal efectivo ${crypto.randomUUID()}` } });
    paymentMethodId = method.id;
    const day = new Date(`${date}T00:00:00.000Z`);
    // Coverage is independent of cash date, legacy metadata and amount.
    return prisma.salaPayment.create({ data: {
      personId, year: day.getUTCFullYear(), month: day.getUTCMonth() + 1,
      coverageStartDate: day, coverageEndDate: sala.addCalendarMonthClamped(day), paidAt: new Date('2000-01-01'), amount: 1, paymentMethodId, registeredById: professorId, operationId: crypto.randomUUID(),
    } });
  }
  it('lets an Online student train and review weights without payment or turns', async () => {
    const f = await fixture('2026-10-20', false, true);
    const youtubeVideoUrl = 'https://www.youtube.com/watch?v=Ab_cD-12345';
    const exercise = await sala.createExerciseDefinition({ name: 'Remo Online', requiresWeight: true, youtubeVideoUrl });
    exerciseDefinitionIds.push(exercise.id);
    const routine = await sala.replaceRoutine({ personId, onlineStudentId: f.participation.id, effectiveFrom: '2026-10-16', days: [{ exercises: [{ exerciseDefinitionId: exercise.id }] }] });
    const day = routine.days[0]!;
    const get = (path: string) => request(app.getHttpServer()).get('/api/portal/sala' + path).set('Cookie', f.cookie);
    const home = await get('').expect(200);
    expect(home.body.data).toMatchObject({ isOnline: true, validity: null, fixed: [], fixedOccurrences: [], reservations: [], replacementWeeks: [], routine: { id: routine.id, status: 'ACTIVE' } });
    const context = (await get('/training-context?date=2026-10-16').expect(200)).body.data;
    const videoDay = { id: day.id, exercises: [{ id: day.exercises[0]!.id, youtubeVideoUrl }] };
    expect(context).toMatchObject({
      routine: { id: routine.id, days: [videoDay] },
      routines: [{ id: routine.id, days: [videoDay] }],
    });
    expect(await prisma.salaParticipation.count({ where: { personId } })).toBe(0);
    const weightPath = `/routines/${routine.id}/days/${day.id}/weights`;
    const changes = [1, 2, 3, 4].map(weekNumber => ({
      id: day.exercises[0]!.id, weekNumber, previousWeightKg: null, weightKg: String(29 + weekNumber),
    }));
    await request(app.getHttpServer()).put('/api/portal/sala' + weightPath)
      .set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send({ changes }).expect(200);
    expect((await get(weightPath).expect(200)).body.data).toEqual([
      { id: day.exercises[0]!.id, exerciseName: 'Remo Online', retired: false, weights: ['30', '31', '32', '33'] },
    ]);
    expect((await get('/training-records/month?month=2026-10').expect(200)).body.data).toEqual([]);
    const weeks = changes.map(({ id, weekNumber, weightKg }) => ({ weekNumber, exercises: [{ id, weightKg }] }));
    await request(app.getHttpServer()).put('/api/portal/sala/training-records/monthly')
      .set('Cookie', f.cookie).set('x-csrf-token', f.csrf)
      .send({ routineId: routine.id, routineDayId: day.id, month: '2026-10', weeks }).expect(200);
    const history = (await get('/training-records/month?month=2026-10').expect(200)).body.data;
    expect(history).toHaveLength(4);
    for (const record of history) expect(record.exercises[0]).not.toHaveProperty('youtubeVideoUrl');
    expect(history).toContainEqual(expect.objectContaining({
      weekNumber: 4, exercises: [expect.objectContaining({ weightKg: '33' })],
    }));
    const booking = await request(app.getHttpServer()).post('/api/portal/sala/reservations').set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send({ date: f.body.date, scheduleSlotId: f.body.scheduleSlotId, startTime: '09:00' }).expect(400);
    expect(booking.body.code).toBe('SALA_ONLINE_NO_IN_PERSON_BOOKING');
    expect(await prisma.salaPayment.count({ where: { personId } })).toBe(0);
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);

    const salaDate = jest.spyOn(sala as unknown as { todayOperational(): string }, 'todayOperational');
    try {
      for (const [date, remaining] of [['2026-11-12', 1], ['2026-11-13', 0], ['2026-11-19', 0]] as const) {
        salaDate.mockReturnValue(date);
        operationalDate.mockReturnValue(date);
        expect((await get('').expect(200)).body.data.routine).toMatchObject({ id: routine.id, status: 'ACTIVE' });
        expect((await sala.listStudents()).find(student => student.id === personId)).toMatchObject({
          routineStatus: 'ACTIVE', routineChangeInDays: remaining, routineTrainingComplete: true,
        });
      }
    } finally {
      salaDate.mockRestore();
    }
  });

  it('keeps the current routine in the Portal through the four-week review and until replacement', async () => {
    const f = await fixture();
    const exercise = await sala.createExerciseDefinition({ name: `Remo ${crypto.randomUUID()}` });
    exerciseDefinitionIds.push(exercise.id);
    const assignment = { personId, salaParticipationId: f.participation.id, days: [{ exercises: [{ exerciseDefinitionId: exercise.id }] }] };
    const current = await sala.replaceRoutine({ ...assignment, effectiveFrom: '2026-10-16' });
    const next = await sala.replaceRoutine({ ...assignment, effectiveFrom: '2026-11-20' });
    const routineOn = async (date: string) => {
      operationalDate.mockReturnValue(date);
      return (await request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200)).body.data.routine;
    };
    expect(await routineOn('2026-11-12')).toMatchObject({ id: current.id, status: 'ACTIVE' });
    expect(await routineOn('2026-11-13')).toMatchObject({ id: current.id, status: 'ACTIVE' });
    expect(await routineOn('2026-11-19')).toMatchObject({ id: current.id, status: 'ACTIVE' });
    expect(await routineOn('2026-11-20')).toMatchObject({ id: next.id, status: 'ACTIVE' });
  });
  async function reverse(paymentId: string) {
    return prisma.salaPaymentReversal.create({ data: { paymentId, reason: 'Reversión sintética', registeredById: professorId, operationId: crypto.randomUUID() } });
  }
  it('derives each fixed occurrence from the coverage dates and counts pending capacity', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'] });
    jest.setSystemTime(new Date('2026-10-16T11:00:00Z'));
    const f = await fixture('2026-10-20');
    await prisma.salaScheduleSlot.update({ where: { id: windowId }, data: { specificCapacity: 1 } });
    const fixed = await sala.createFixed({ personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, serviceTypeId: f.muscle.id, startTime: '09:00', startDate: '2026-10-13' });
    expect(await sala.fixedOccurrenceStates(personId, ['2026-10-13', '2026-10-20'])).toEqual(expect.arrayContaining([
      expect.objectContaining({ fixedSalaBookingId: fixed.id, date: '2026-10-13', status: 'RESERVED' }),
      expect.objectContaining({ fixedSalaBookingId: fixed.id, date: '2026-10-20', status: 'PENDING_PAYMENT' }),
    ]));
    expect((await sala.availability('2026-10-20')).find((item) => item.startTime === '09:00')).toMatchObject({ reserved: 1, available: 0 });
    const portal = await request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200);
    expect(portal.body.data.fixedOccurrences).toEqual(expect.arrayContaining([expect.objectContaining({ date: '2026-10-20', status: 'PENDING_PAYMENT' })]));
    await payment('2026-11-20');
    expect(await sala.fixedOccurrenceStates(personId, ['2026-10-20'])).toEqual([expect.objectContaining({ status: 'PENDING_PAYMENT' })]);
    const paid = await prisma.salaPayment.create({ data: { personId, year: 2026, month: 10, coverageStartDate: new Date('2026-10-08'), coverageEndDate: new Date('2026-11-08'), paidAt: new Date('2026-10-08'), amount: 1, paymentMethodId, registeredById: professorId, operationId: crypto.randomUUID() } });
    expect(await sala.fixedOccurrenceStates(personId, ['2026-10-20'])).toEqual([expect.objectContaining({ status: 'RESERVED' })]);
    await reverse(paid.id);
    expect(await sala.fixedOccurrenceStates(personId, ['2026-10-20'])).toEqual([expect.objectContaining({ status: 'PENDING_PAYMENT' })]);
  });
  it('cancels only an expired unpaid occurrence and never reactivates it after late payment', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'] });
    jest.setSystemTime(new Date('2026-10-16T11:00:00Z'));
    const f = await fixture('2026-10-20');
    const fixed = await sala.createFixed({ personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, serviceTypeId: f.muscle.id, startTime: '09:00', startDate: '2026-09-29' });
    await prisma.fixedSalaBooking.update({ where: { id: fixed.id }, data: { createdAt: new Date('2026-09-01T00:00:00Z') } });
    const first = await sala.fixedOccurrenceStates(personId, ['2026-09-29', '2026-10-20']);
    expect(first).toEqual(expect.arrayContaining([
      expect.objectContaining({ date: '2026-09-29', status: 'CANCELLED', cancelledForNonPayment: true }),
      expect.objectContaining({ date: '2026-10-20', status: 'PENDING_PAYMENT' }),
    ]));
    expect((await sala.availability('2026-09-29')).find((item) => item.startTime === '09:00')?.reserved).toBe(0);
    await sala.fixedOccurrenceStates(personId, ['2026-09-29']);
    expect(await prisma.salaOccurrence.count({ where: { fixedSalaBookingId: fixed.id, date: new Date('2026-09-29') } })).toBe(1);
    await payment('2026-09-29');
    expect(await sala.fixedOccurrenceStates(personId, ['2026-09-29'])).toEqual([expect.objectContaining({ status: 'CANCELLED' })]);
    expect((await prisma.fixedSalaBooking.findUniqueOrThrow({ where: { id: fixed.id } })).endDate).toBeNull();
  });
  function reserve(f: Awaited<ReturnType<typeof fixture>>) {
    return request(app.getHttpServer()).post('/api/portal/sala/reservations').set('Cookie', f.cookie).set('x-csrf-token', f.csrf)
      .send({ date: f.body.date, scheduleSlotId: f.body.scheduleSlotId, startTime: f.body.startTime, serviceTypeId: f.muscle.id });
  }
  it('releases exactly one weekly session by cancelling a fixed date through Portal and permits one general Sala replacement', async () => {
    const f = await fixture('2026-10-27');
    await prisma.salaPlan.update({ where: { id: planId }, data: { weeklySessions: 2 } });
    await prisma.salaScheduleSlot.update({ where: { id: windowId }, data: { durationMinutes: 240 } });
    await payment('2026-10-16');
    const fixedInput = { personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, startDate: f.body.date };
    const first = await sala.createFixed({ ...fixedInput, startTime: '09:00' });
    await sala.createFixed({ ...fixedInput, startTime: '10:00' });
    const reserveAt = (date: string, startTime: string) => request(app.getHttpServer()).post('/api/portal/sala/reservations').set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send({ date, startTime, scheduleSlotId: windowId });
    expect((await reserveAt(f.body.date, '11:00').expect(403)).body.code).toBe('PORTAL_SALA_REPLACEMENT_REQUIRED');
    await request(app.getHttpServer()).post(`/api/portal/sala/fixed-bookings/${first.id}/occurrences/${f.body.date}/cancel`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).expect(200);
    const replacement = await reserveAt(f.body.date, '11:00').expect(201);
    expect(replacement.body.data).toMatchObject({ serviceTypeId: null, serviceDurationMinutes: 60 });
    expect((await reserveAt(f.body.date, '12:00').expect(403)).body.code).toBe('PORTAL_SALA_REPLACEMENT_REQUIRED');
    expect((await reserveAt('2026-11-03', '11:00').expect(403)).body.code).toBe('PORTAL_SALA_REPLACEMENT_REQUIRED');
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(1);
    expect(await prisma.fixedSalaBooking.findUnique({ where: { id: first.id } })).toMatchObject({ endDate: null });
    expect(await prisma.salaOccurrence.findMany({ where: { fixedSalaBookingId: first.id } })).toEqual([expect.objectContaining({ date: new Date(f.body.date), status: 'CANCELLED' })]);
  });
  async function replacementFixture(limit = 2) {
    const f = await fixture();
    await prisma.salaPlan.update({ where: { id: planId }, data: { weeklySessions: limit } });
    await prisma.salaScheduleSlot.update({ where: { id: windowId }, data: { durationMinutes: 300 } });
    await payment('2026-10-16');
    const first = await sala.createFixed({ personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, startDate: f.body.date, startTime: '09:00' });
    const second = await sala.createFixed({ personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, startDate: f.body.date, startTime: '10:00' });
    const cancel = (id: string) => request(app.getHttpServer()).post(`/api/portal/sala/fixed-bookings/${id}/occurrences/${f.body.date}/cancel`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf);
    const reserveAt = (startTime: string, date = f.body.date) => request(app.getHttpServer()).post('/api/portal/sala/reservations').set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send({ scheduleSlotId: windowId, date, startTime });
    return { ...f, first, second, cancel, reserveAt };
  }
  async function internalReplacementFixture(role: Role) {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    jest.setSystemTime(new Date('2026-10-16T11:00:00Z'));
    const f = await replacementFixture();
    const destination = await sala.createSlot({ weekday: 'WEDNESDAY', startTime: '09:00', durationMinutes: 180, specificCapacity: 5 });
    await prisma.salaOccurrence.create({ data: { personId, scheduleSlotId: windowId, fixedSalaBookingId: f.first.id, date: new Date(f.body.date), origin: 'FIXED', status: 'RESERVED', createdBy: professorId, lastModifiedBy: professorId } });
    await f.cancel(f.first.id).expect(200);
    const source = await prisma.salaOccurrence.findUniqueOrThrow({ where: { fixedSalaBookingId_date: { fixedSalaBookingId: f.first.id, date: new Date(f.body.date) } } });
    expect(source).toMatchObject({ status: 'CANCELLED', origin: 'FIXED', createdBy: professorId, lastModifiedBy: null, cancelledForNonPaymentAt: null });
    await prisma.internalUserRole.deleteMany({ where: { internalUserId: professorId } });
    await prisma.internalUserRole.create({ data: { internalUserId: professorId, role } });
    await app.get(AuthService).provisionCredential(professorId, 'ValidPass1!');
    await prisma.internalCredential.update({ where: { internalUserId: professorId }, data: { mustChangePassword: false } });
    const user = await prisma.internalUser.findUniqueOrThrow({ where: { id: professorId } });
    const login = await request(app.getHttpServer()).post('/api/auth/login').send({ email: user.email, password: 'ValidPass1!' }).expect(200);
    const reassign = (startTime = '09:00') => request(app.getHttpServer()).post(`/api/sala/fixed-bookings/${f.first.id}/occurrences/${f.body.date}/reassign`)
      .set('Cookie', login.headers['set-cookie'][0] as string).set('x-csrf-token', login.body.data.csrfToken as string)
      .send({ targetDate: '2026-10-21', scheduleSlotId: destination.id, startTime });
    const weeks = () => sala.listPortalReplacementWeeks(personId, '2026-10-16');
    const cleanupDestination = async () => {
      await prisma.oneOffReservation.deleteMany({ where: { scheduleSlotId: destination.id } });
      await prisma.salaScheduleSlot.delete({ where: { id: destination.id } });
    };
    return { ...f, source, reassign, weeks, cleanupDestination };
  }
  it.each([Role.PROFESSOR, Role.ADMINISTRATIVE, Role.GENERAL_ADMIN])('allows %s to reassign a Portal cancellation exactly once without changing its provenance', async role => {
    const f = await internalReplacementFixture(role);
    try {
      const recurrence = await prisma.fixedSalaBooking.findMany({ where: { personId }, orderBy: { id: 'asc' } });
      expect(await f.weeks()).toEqual([{ weekStart: '2026-10-19', weekEnd: '2026-10-25', available: 1 }]);
      const result = await f.reassign().expect(201);
      expect(await prisma.oneOffReservation.findUnique({ where: { id: result.body.data.id } })).toMatchObject({ personId, date: new Date('2026-10-21'), serviceTypeId: null });
      expect(await prisma.salaOccurrence.findUnique({ where: { id: f.source.id } })).toEqual(f.source);
      expect(await f.weeks()).toEqual([]);
      expect((await f.reassign('10:00').expect(409)).body).toMatchObject({ code: 'SALA_FIXED_OCCURRENCE_REPLACEMENT_ALREADY_USED', message: 'Esta fecha ya fue cancelada y su reemplazo ya fue utilizado.' });
      expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(1);
      expect(await prisma.fixedSalaBooking.findMany({ where: { personId }, orderBy: { id: 'asc' } })).toEqual(recurrence);
    } finally { await f.cleanupDestination(); }
  });
  it('rejects internal reassignment after the Portal has already spent its replacement credit', async () => {
    const f = await internalReplacementFixture(Role.PROFESSOR);
    try {
      await f.reserveAt('11:00').expect(201);
      expect(await f.weeks()).toEqual([]);
      expect((await f.reassign().expect(409)).body.code).toBe('SALA_FIXED_OCCURRENCE_REPLACEMENT_ALREADY_USED');
      expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(1);
      expect(await prisma.salaOccurrence.findUnique({ where: { id: f.source.id } })).toEqual(f.source);
    } finally { await f.cleanupDestination(); }
  });
  it('serializes competing internal replacements of a Portal cancellation and spends only one credit', async () => {
    const f = await internalReplacementFixture(Role.PROFESSOR);
    try {
      const results = await Promise.all([f.reassign(), f.reassign('10:00')]);
      expect(results.map(result => result.status).sort()).toEqual([201, 409]);
      expect(results.find(result => result.status === 409)?.body.code).toBe('SALA_FIXED_OCCURRENCE_REPLACEMENT_ALREADY_USED');
      expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(1);
      expect(await f.weeks()).toEqual([]);
      expect(await prisma.salaOccurrence.findUnique({ where: { id: f.source.id } })).toEqual(f.source);
    } finally { await f.cleanupDestination(); }
  });
  it('denies free Portal reservations even when a Plan 3 has only two configured fixed bookings', async () => {
    const f = await replacementFixture(3);
    expect((await f.reserveAt('11:00').expect(403)).body.code).toBe('PORTAL_SALA_REPLACEMENT_REQUIRED');
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
  });
  it('allows exactly two replacements for two cancellations and returns credit after cancelling a replacement', async () => {
    const f = await replacementFixture();
    await f.cancel(f.first.id).expect(200); await f.cancel(f.second.id).expect(200);
    const projection = () => request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200);
    expect((await projection()).body.data.replacementWeeks).toEqual([{ weekStart: '2026-10-19', weekEnd: '2026-10-25', available: 2 }]);
    const one = await f.reserveAt('11:00').expect(201);
    await f.reserveAt('12:00').expect(201);
    expect((await f.reserveAt('13:00').expect(403)).body.code).toBe('PORTAL_SALA_REPLACEMENT_REQUIRED');
    expect((await projection()).body.data.replacementWeeks).toEqual([]);
    await request(app.getHttpServer()).post(`/api/portal/sala/reservations/${one.body.data.id}/cancel`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).expect(200);
    expect((await projection()).body.data.replacementWeeks).toEqual([{ weekStart: '2026-10-19', weekEnd: '2026-10-25', available: 1 }]);
    await f.reserveAt('13:00').expect(201);
    expect(await prisma.oneOffReservation.count({ where: { personId, cancelledAt: null } })).toBe(2);
  });
  it('grants no replacement credit for an internal reassignment, including after its reservation is cancelled', async () => {
    const f = await fixedFixture();
    const destination = await sala.createSlot({ weekday: 'WEDNESDAY', startTime: '09:00', durationMinutes: 120, specificCapacity: 5 });
    try {
      const replacement = await sala.reassignFixedOccurrence(f.fixed.id, '2026-10-20', { targetDate: '2026-10-21', scheduleSlotId: destination.id, startTime: '09:00' }, professorId);
      expect(await prisma.salaOccurrence.findFirstOrThrow({ where: { fixedSalaBookingId: f.fixed.id } })).toMatchObject({ status: 'CANCELLED', lastModifiedBy: professorId, cancelledForNonPaymentAt: null });
      const projection = () => request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200);
      expect((await projection()).body.data.replacementWeeks).toEqual([]);
      await sala.cancelReservation(replacement.id);
      expect((await projection()).body.data.replacementWeeks).toEqual([]);
      await f.cancelDate('2026-10-27').expect(200);
      expect((await projection()).body.data.replacementWeeks).toEqual([{ weekStart: '2026-10-26', weekEnd: '2026-11-01', available: 1 }]);
    } finally {
      await prisma.oneOffReservation.deleteMany({ where: { scheduleSlotId: destination.id } });
      await prisma.salaScheduleSlot.delete({ where: { id: destination.id } });
    }
  });
  it.each(['nonpayment', 'administrative'] as const)('does not grant Portal replacements for %s cancellation', async kind => {
    const f = await replacementFixture();
    await sala.commandOccurrence({ personId, scheduleSlotId: windowId, date: f.body.date, sourceId: f.first.id, startTime: '09:00', status: 'CANCELLED' }, professorId);
    if (kind === 'nonpayment') await prisma.salaOccurrence.updateMany({ where: { fixedSalaBookingId: f.first.id }, data: { lastModifiedBy: null, cancelledForNonPaymentAt: new Date() } });
    expect((await f.reserveAt('11:00').expect(403)).body.code).toBe('PORTAL_SALA_REPLACEMENT_REQUIRED');
    expect((await request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200)).body.data.replacementWeeks).toEqual([]);
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
  });
  it('keeps weekly consumption authoritative even when cancellation credit remains', async () => {
    const f = await replacementFixture();
    await f.cancel(f.first.id).expect(200);
    await prisma.salaOccurrence.create({ data: { personId, scheduleSlotId: windowId, date: new Date(f.body.date), startTime: new Date('1970-01-01T13:00:00Z'), origin: 'SPONTANEOUS', status: 'ATTENDED', createdBy: professorId, lastModifiedBy: professorId } });
    expect((await f.reserveAt('11:00').expect(409)).body.code).toBe('SALA_WEEKLY_LIMIT_EXCEEDED');
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
  });
  it('requires validity in addition to an available replacement', async () => {
    const f = await replacementFixture();
    await f.cancel(f.first.id).expect(200);
    const paid = await prisma.salaPayment.findFirstOrThrow({ where: { personId } });
    await reverse(paid.id);
    expect((await f.reserveAt('11:00').expect(403)).body.code).toBe('PORTAL_SALA_VALIDITY_REQUIRED');
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
  });
  it('serializes concurrent Portal reservations so one cancellation creates only one replacement', async () => {
    const f = await replacementFixture(3);
    await f.cancel(f.first.id).expect(200);
    const results = await Promise.all([f.reserveAt('11:00'), f.reserveAt('12:00')]);
    expect(results.map(result => result.status).sort()).toEqual([201, 403]);
    expect(results.find(result => result.status === 403)!.body.code).toBe('PORTAL_SALA_REPLACEMENT_REQUIRED');
    expect(await prisma.oneOffReservation.count({ where: { personId, cancelledAt: null } })).toBe(1);
  });
  it('counts internal reservations as used replacements and releases a cancelled one-off occurrence', async () => {
    const f = await replacementFixture(3);
    await f.cancel(f.first.id).expect(200);
    const internal = await sala.createReservation({ personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, date: f.body.date, startTime: '11:00' });
    expect((await f.reserveAt('12:00').expect(403)).body.code).toBe('PORTAL_SALA_REPLACEMENT_REQUIRED');
    await sala.commandOccurrence({ personId, scheduleSlotId: windowId, date: f.body.date, sourceId: internal.id, startTime: '11:00', status: 'CANCELLED' }, professorId);
    await f.reserveAt('12:00').expect(201);
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(2);
  });
  it.each(['reservations', 'fixed-bookings'].flatMap(path => ['09:00', '09:30', '09:15', '09:45'].map(startTime => [path, startTime])))('validates planned Portal %s starts at %s in SalaService', async (path, startTime) => {
    const f = await fixture(undefined, true);
    await payment(f.body.date);
    const valid = path === 'reservations' && startTime === '09:00';
    const response = await request(app.getHttpServer()).post(`/api/portal/sala/${path}`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf)
      .send({ scheduleSlotId: windowId, serviceTypeId: f.muscle.id, startTime, ...(path === 'reservations' ? { date: f.body.date } : { startDate: f.body.startDate }) }).expect(path === 'fixed-bookings' ? 404 : valid ? 201 : 409);
    if (valid) expect(response.body.data.startTime).toContain(`T${startTime}:00`);
    else {
      if (path === 'reservations') expect(response.body.code).toBe('SALA_REQUIRED_SLOTS_UNAVAILABLE');
      expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
      expect(await prisma.fixedSalaBooking.count({ where: { personId } })).toBe(1);
    }
  });
  it.each(['09:00', '09:30', '09:15', '09:45'])('returns 404 for Portal fixed changes at %s and preserves the booking', async startTime => {
    const f = await fixture();
    const fixed = await sala.createFixed({ personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, startDate: f.body.startDate, startTime: '09:00' });
    await request(app.getHttpServer()).post(`/api/portal/sala/fixed-bookings/${fixed.id}/change`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send({ ...f.body, startTime }).expect(404);
    expect(await prisma.fixedSalaBooking.findUnique({ where: { id: fixed.id }, include: { scheduleSlot: true, serviceType: true } })).toEqual(fixed);
  });
  it('uses Portal CSRF for reservations and fixed bookings when an internal session coexists', async () => {
    const f = await fixture(undefined, true);
    const auth = app.get(AuthService);
    await auth.provisionCredential(professorId, 'ValidPass1!');
    await prisma.internalCredential.update({ where: { internalUserId: professorId }, data: { mustChangePassword: false } });
    const user = await prisma.internalUser.findUniqueOrThrow({ where: { id: professorId } });
    const login = await request(app.getHttpServer()).post('/api/auth/login').send({ email: user.email, password: 'ValidPass1!' }).expect(200);
    const internalCookie = (login.headers['set-cookie'][0] as string).split(';')[0]!;
    const portalCookie = f.cookie.split(';')[0]!;
    const bothCookies = `${internalCookie}; ${portalCookie}`;
    expect(f.csrf).not.toBe(login.body.data.csrfToken);
    await payment(f.body.date);
    const body = { date: f.body.date, scheduleSlotId: f.body.scheduleSlotId, startTime: f.body.startTime, serviceTypeId: f.muscle.id };
    const denied = await request(app.getHttpServer()).post('/api/portal/sala/reservations').set('Cookie', bothCookies).set('x-csrf-token', 'invalid-portal-csrf').send(body).expect(403);
    expect(denied.body.code).toBe('CSRF_INVALID');
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
    const reserved = await request(app.getHttpServer()).post('/api/portal/sala/reservations').set('Cookie', bothCookies).set('x-csrf-token', f.csrf).send(body).expect(201);
    expect(reserved.body.data).toMatchObject({ personId, serviceTypeId: f.muscle.id });
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(1);
    const fixedBody = { startDate: f.body.startDate, scheduleSlotId: windowId, startTime: '10:00' };
    await request(app.getHttpServer()).post('/api/portal/sala/fixed-bookings').set('Cookie', bothCookies).set('x-csrf-token', f.csrf).send(fixedBody).expect(404);
    expect(await prisma.fixedSalaBooking.count({ where: { personId } })).toBe(1);
  });
  it('lists only services from the authenticated person plan and rejects a forged reservation with a valid payment', async () => {
    const f = await fixture(undefined, true);
    await payment(f.body.date);
    const listed = await request(app.getHttpServer()).get('/api/portal/sala/services').set('Cookie', f.cookie).expect(200);
    expect(listed.body.data).toEqual([{ id: f.muscle.id, name: 'Musculación', durationMinutes: 60 }]);
    await request(app.getHttpServer()).get('/api/portal/sala/services').expect(401);
    const body = { date: f.body.date, scheduleSlotId: f.body.scheduleSlotId, startTime: f.body.startTime };
    const denied = await request(app.getHttpServer()).post('/api/portal/sala/reservations').set('Cookie', f.cookie).set('x-csrf-token', f.csrf)
      .send({ ...body, serviceTypeId: f.calisthenics.id }).expect(400);
    expect(denied.body.code).toBe('SALA_SERVICE_NOT_INCLUDED_IN_PLAN');
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
    const allowed = await request(app.getHttpServer()).post('/api/portal/sala/reservations').set('Cookie', f.cookie).set('x-csrf-token', f.csrf)
      .send({ ...body, serviceTypeId: f.muscle.id }).expect(201);
    expect(allowed.body.data).toMatchObject({ personId, serviceTypeId: f.muscle.id });
    expect(await prisma.salaPayment.count({ where: { personId } })).toBe(1);
  });
  it('preserves internal fixed bookings after a plan service change and only lists them in Portal', async () => {
    const f = await fixture();
    const fixed = await sala.createFixed({ personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, startDate: f.body.startDate, startTime: '09:00', serviceTypeId: f.muscle.id });
    await sala.updatePlan(planId, { name: 'Plan actualizado', monthlyAmount: 20000, weeklySessions: 5, serviceTypeIds: [f.calisthenics.id] });
    await request(app.getHttpServer()).post('/api/portal/sala/fixed-bookings').set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send(f.body).expect(404);
    await request(app.getHttpServer()).post(`/api/portal/sala/fixed-bookings/${fixed.id}/change`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send(f.body).expect(404);
    await request(app.getHttpServer()).post(`/api/portal/sala/fixed-bookings/${fixed.id}/end`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send({ endDate: f.body.date }).expect(404);
    expect(await prisma.fixedSalaBooking.findUnique({ where: { id: fixed.id }, include: { scheduleSlot: true, serviceType: true } })).toEqual(fixed);
    const listed = await request(app.getHttpServer()).get('/api/portal/sala/fixed-bookings').set('Cookie', f.cookie).expect(200);
    expect(listed.body.data).toEqual([expect.objectContaining({ id: fixed.id, serviceType: expect.objectContaining({ id: f.muscle.id }) })]);
  });
  it('allows general Sala and returns no service options for an unlinked plan or inactive participation', async () => {
    const f = await fixture(undefined, true);
    await payment(f.body.date);
    const body = { date: f.body.date, scheduleSlotId: f.body.scheduleSlotId, startTime: f.body.startTime };
    const general = await request(app.getHttpServer()).post('/api/portal/sala/reservations').set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send(body).expect(201);
    expect(general.body.data).toMatchObject({ serviceTypeId: null, serviceDurationMinutes: 60 });
    await prisma.salaPlanService.deleteMany({ where: { planId } });
    const legacy = await request(app.getHttpServer()).get('/api/portal/sala/services').set('Cookie', f.cookie).expect(200);
    expect(legacy.body.data).toEqual([]);
    await prisma.salaParticipation.update({ where: { id: f.participation.id }, data: { endDate: new Date() } });
    const inactive = await request(app.getHttpServer()).get('/api/portal/sala/services').set('Cookie', f.cookie).expect(200);
    expect(inactive.body.data).toEqual([]);
  });
  it.each([
    ['2026-10-15', '09:00', '12:49:00Z', 400, 'PORTAL_DATE_OUT_OF_RANGE'],
    ['2026-10-16', '09:00', '12:49:00Z', 400, 'PORTAL_SALA_TIME_PASSED'],
    ['2026-10-16', '10:00', '13:24:59.999Z', 201, null],
    ['2026-10-16', '10:00', '13:25:00Z', 201, null],
    ['2026-10-16', '10:00', '13:25:00.001Z', 400, 'PORTAL_SALA_TIME_PASSED'],
    ['2026-10-16', '10:00', '12:49:00Z', 201, null],
    ['2026-11-15', '09:00', '12:49:00Z', 201, null],
    ['2026-11-16', '09:00', '12:49:00Z', 400, 'PORTAL_DATE_OUT_OF_RANGE'],
  ])('applies Portal time bounds to %s at %s with current UTC time %s', async (date, startTime, now, status, code) => {
    const f = await fixture(date as string, true);
    await prisma.salaServiceType.update({ where: { id: f.muscle.id }, data: { durationMinutes: 45 } });
    // 10:00–10:45 Buenos Aires: 13:25 UTC leaves exactly 20 minutes.
    reservationNow.mockReturnValue(new Date(`2026-10-16T${now}`));
    await payment(f.body.date);
    f.body.startTime = startTime as string;
    const result = await reserve(f).expect(status as number);
    if (code) expect(result.body.code).toBe(code);
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(status === 201 ? 1 : 0);
    if (status !== 201) expect(await prisma.salaOccurrence.count({ where: { personId } })).toBe(1);
    if (status === 201) expect(result.body.data.serviceDurationMinutes).toBe(45);
  });
  it.each([
    ['12:40:00Z', 201],
    ['12:40:00.001Z', 400],
    ['13:00:00Z', 400],
  ])('applies the 20-minute minimum to the legacy start fallback at %s', async (now, status) => {
    const f = await fixture('2026-10-16', true);
    await payment(f.body.date);
    // The fallback resolves to 09:00–10:00 Buenos Aires.
    reservationNow.mockReturnValue(new Date(`2026-10-16T${now}`));
    const result = await request(app.getHttpServer()).post('/api/portal/sala/reservations').set('Cookie', f.cookie).set('x-csrf-token', f.csrf)
      .send({ date: f.body.date, scheduleSlotId: windowId, serviceTypeId: f.muscle.id }).expect(status as number);
    if (status === 400) {
      expect(result.body.code).toBe('PORTAL_SALA_TIME_PASSED');
      expect(result.body.message).toBe('Ese horario ya no admite reservas porque quedan menos de 20 minutos de actividad. Elegí otro horario.');
      expect(await prisma.salaOccurrence.count({ where: { personId } })).toBe(1);
    }
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(status === 201 ? 1 : 0);
  });
  it('rejects past Portal availability while preserving internal retrospective availability', async () => {
    const f = await fixture('2026-10-15');
    const result = await request(app.getHttpServer()).get('/api/portal/sala/availability?date=2026-10-15').set('Cookie', f.cookie).expect(400);
    expect(result.body.code).toBe('PORTAL_DATE_OUT_OF_RANGE');
    expect(await sala.availability('2026-10-15')).not.toHaveLength(0);
  });
  it('keeps future active and cancelled reservations until their actual start, with historical fallback', async () => {
    const f = await fixture('2026-10-16');
    const active = await sala.createReservation({ personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, date: f.body.date, serviceTypeId: f.muscle.id, startTime: '10:00' });
    const cancelled = await sala.createReservation({ personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, date: f.body.date, serviceTypeId: f.muscle.id, startTime: '09:00' });
    await sala.cancelReservation(cancelled.id);
    // The real activity start differs from the window start.
    await prisma.oneOffReservation.update({ where: { id: cancelled.id }, data: { startTime: new Date('1970-01-01T09:30:00Z') } });
    reservationNow.mockReturnValue(new Date('2026-10-16T12:15:00Z'));
    const visible = await request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200);
    expect(visible.body.data.reservations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: active.id, cancelledAt: null }),
      expect.objectContaining({ id: cancelled.id, cancelledAt: expect.any(String) }),
    ]));
    reservationNow.mockReturnValue(new Date('2026-10-16T12:30:00Z'));
    const expired = await request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200);
    expect(expired.body.data.reservations.map((item: { id: string }) => item.id)).toEqual([active.id]);
    await prisma.oneOffReservation.update({ where: { id: cancelled.id }, data: { startTime: null } });
    reservationNow.mockReturnValue(new Date('2026-10-16T11:59:00Z'));
    const legacy = await request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200);
    expect(legacy.body.data.reservations).toEqual(expect.arrayContaining([expect.objectContaining({ id: cancelled.id, startTime: expect.stringContaining('T09:00:00') })]));
    expect((await prisma.oneOffReservation.findUniqueOrThrow({ where: { id: cancelled.id } })).cancelledAt).not.toBeNull();
  });
  it('uses Argentina midnight for the operational day and month', () => {
    operationalDate.mockRestore();
    const portal = app.get(PortalService) as unknown as { todayOperational(): string };
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-16T02:59:59Z'));
      expect(portal.todayOperational()).toBe('2026-10-15');
      jest.setSystemTime(new Date('2026-10-16T03:00:00Z'));
      expect(portal.todayOperational()).toBe('2026-10-16');
      jest.setSystemTime(new Date('2026-11-01T02:59:59Z'));
      expect(portal.todayOperational()).toBe('2026-10-31');
    } finally {
      jest.useRealTimers();
    }
  });
  it.each(['2026-10-01', '2026-10-10', '2026-10-15'])('rejects a date without validity, including %s before midmonth', async date => {
    operationalDate.mockReturnValue(date === '2026-10-01' ? date : '2026-10-05');
    const f = await fixture(date);
    expect((await reserve(f).expect(403)).body.code).toBe('PORTAL_SALA_VALIDITY_REQUIRED');
    expect(await prisma.salaPayment.count({ where: { personId } })).toBe(0);
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
  });
  it.each(['2026-10-16', '2026-10-20', '2026-10-25', '2026-10-31'])('blocks the unpaid reserved date %s even when today is October 5', async date => {
    operationalDate.mockReturnValue('2026-10-05');
    const f = await fixture(date);
    const denied = await reserve(f).expect(403);
    expect(denied.body).toMatchObject({
      statusCode: 403, code: 'PORTAL_SALA_VALIDITY_REQUIRED',
      message: 'Necesitás tener vigencia de Sala para reservar esa fecha.',
    });
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
  });
  it.each(['2026-10-05', '2026-10-15', '2026-10-16', '2026-10-20', '2026-10-25', '2026-10-31'])('allows the paid reserved date %s when today is October 5', async date => {
    operationalDate.mockReturnValue('2026-10-05');
    const f = await fixture(date, true);
    await payment(date);
    await reserve(f).expect(201);
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(1);
  });
  it.each(['2026-11-05', '2026-11-15'])('rejects a future date %s without coverage', async date => {
    operationalDate.mockReturnValue('2026-10-20');
    const f = await fixture(date);
    expect((await reserve(f).expect(403)).body.code).toBe('PORTAL_SALA_VALIDITY_REQUIRED');
    expect(await prisma.salaPayment.count({ where: { personId } })).toBe(0);
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
  });
  it.each(['2026-11-16', '2026-11-20'])('blocks an unpaid future-month date %s in the second fortnight', async date => {
    operationalDate.mockReturnValue('2026-10-25');
    const f = await fixture(date);
    const denied = await reserve(f).expect(403);
    expect(denied.body).toMatchObject({ code: 'PORTAL_SALA_VALIDITY_REQUIRED' });
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
  });
  it('allows a paid future-month date in the second fortnight', async () => {
    operationalDate.mockReturnValue('2026-10-25');
    const f = await fixture('2026-11-20', true);
    await payment(f.body.date);
    await reserve(f).expect(201);
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(1);
  });
  it.each([
    ['2026-10-16', 201], ['2026-11-15', 201],
    ['2026-10-15', 400], ['2026-11-16', 400],
  ])('keeps the operational 30-day window inclusive for %s', async (date, status) => {
    const f = await fixture(date, true);
    await payment(date);
    const result = await reserve(f).expect(status);
    if (status === 400) expect(result.body.code).toBe('PORTAL_DATE_OUT_OF_RANGE');
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(status === 201 ? 1 : 0);
  });

  it('allows the inclusive end across months and rejects the following day and reversed coverage', async () => {
    operationalDate.mockReturnValue('2026-11-01');
    const f = await fixture('2026-11-20', true);
    const paid = await payment('2026-10-20');
    expect((await request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200)).body.data.validity).toEqual({ hasValidAccess: true, validUntil: '2026-11-20' });
    await reserve(f).expect(201);
    const next = { ...f, body: { ...f.body, date: '2026-11-21' } };
    expect((await reserve(next).expect(403)).body.code).toBe('PORTAL_SALA_VALIDITY_REQUIRED');
    await reverse(paid.id);
    expect((await reserve(f).expect(403)).body.code).toBe('PORTAL_SALA_VALIDITY_REQUIRED');
  });
  it('allows the same Portal reservation after renewing validity', async () => {
    const f = await fixture(undefined, true);
    const denied = await reserve(f).expect(403);
    expect(denied.body.code).toBe('PORTAL_SALA_VALIDITY_REQUIRED');
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
    const method = await prisma.paymentMethod.create({ data: { name: `Portal manual ${crypto.randomUUID()}` } });
    paymentMethodId = method.id;
    const registered = await sala.createPayment({ personId, planId, paidAt: operationalDate.getMockImplementation()!(), paymentMethodId, amount: '20000', operationId: crypto.randomUUID() }, professorId);
    expect(registered.amount).toBe('20000');
    await reserve(f).expect(201);
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(1);
  });
  it('requires validity for the requested date and creates no reservation without it', async () => {
    const f = await fixture();
    const denied = await reserve(f).expect(403);
    expect(denied.body).toMatchObject({ code: 'PORTAL_SALA_VALIDITY_REQUIRED', message: 'Necesitás tener vigencia de Sala para reservar esa fecha.' });
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
  });
  it('accepts coverage independently of cash date or amount and preserves a reservation after reversal', async () => {
    const f = await fixture(undefined, true);
    const paid = await payment(f.body.date);
    const created = await reserve(f).expect(201);
    const id = created.body.data.id as string;
    const before = await prisma.oneOffReservation.findUniqueOrThrow({ where: { id } });
    await reverse(paid.id);
    expect(await prisma.oneOffReservation.findUniqueOrThrow({ where: { id } })).toEqual(before);
    await reserve(f).expect(403);
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(1);
    // Availability remains available even after reversal.
    await request(app.getHttpServer()).get(`/api/portal/sala/availability?date=${f.body.date}`).set('Cookie', f.cookie).expect(200);
  });
  it('still allows cancellation after reversal', async () => {
    // Cancellation uses the real instant; keep its booking future while controlling payment eligibility.
    const future = new Date();
    future.setUTCMonth(future.getUTCMonth() + 1, 20);
    const date = future.toISOString().slice(0, 10);
    operationalDate.mockReturnValue(`${date.slice(0, 7)}-16`);
    const f = await fixture(date, true);
    const paid = await payment(date);
    const created = await reserve(f).expect(201);
    await reverse(paid.id);
    await request(app.getHttpServer()).post(`/api/portal/sala/reservations/${created.body.data.id}/cancel`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).expect(200);
    expect((await prisma.oneOffReservation.findUniqueOrThrow({ where: { id: created.body.data.id } })).cancelledAt).not.toBeNull();
  });
  it('rejects a valid payment for another month', async () => {
    const f = await fixture();
    const other = new Date(f.body.date); other.setUTCMonth(other.getUTCMonth() + 1, 1);
    await payment(other.toISOString().slice(0, 10));
    const denied = await reserve(f).expect(403);
    expect(denied.body.code).toBe('PORTAL_SALA_VALIDITY_REQUIRED');
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(0);
  });
  it.each([['2026-11-10', 403], ['2026-11-20', 403]])('treats reversed payment as pending for reserved date %s', async (date, status) => {
    operationalDate.mockReturnValue('2026-10-25');
    const f = await fixture(date);
    const paid = await payment(f.body.date);
    await reverse(paid.id);
    expect(await prisma.salaPayment.findUniqueOrThrow({ where: { id: paid.id } })).toEqual(paid);
    const result = await reserve(f).expect(status);
    if (status === 403) expect(result.body).toMatchObject({ code: 'PORTAL_SALA_VALIDITY_REQUIRED' });
    expect(await prisma.oneOffReservation.count({ where: { personId } })).toBe(status === 201 ? 1 : 0);
  });
  it.each(['2026-10-05', '2026-10-15', '2026-10-16', '2026-10-25'])('reports current validity independently of operational day %s', async today => {
    operationalDate.mockReturnValue(today);
    const f = await fixture();
    const pending = await request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200);
    expect(pending.body.data.validity).toEqual({ hasValidAccess: false, validUntil: null });
    const paid = await payment('2026-10-01');
    const before = await request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200);
    expect(before.body.data.validity).toEqual({ hasValidAccess: true, validUntil: '2026-11-01' });
    await reverse(paid.id);
    const after = await request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200);
    expect(after.body.data.validity).toEqual({ hasValidAccess: false, validUntil: null });
  });
  it.each([Role.PROFESSOR, Role.ADMINISTRATIVE, Role.GENERAL_ADMIN])('allows an internal reservation as %s without any monthly payment', async role => {
    const f = await fixture();
    const auth = app.get(AuthService);
    if (role !== Role.PROFESSOR) await prisma.internalUserRole.create({ data: { internalUserId: professorId, role } });
    await auth.provisionCredential(professorId, 'ValidPass1!');
    await prisma.internalCredential.update({ where: { internalUserId: professorId }, data: { mustChangePassword: false } });
    const user = await prisma.internalUser.findUniqueOrThrow({ where: { id: professorId } });
    await prisma.internalUserRole.deleteMany({ where: { internalUserId: professorId, role: { not: role } } });
    const login = await request(app.getHttpServer()).post('/api/auth/login').send({ email: user.email, password: 'ValidPass1!' }).expect(200);
    const created = await request(app.getHttpServer()).post('/api/sala/reservations').set('Cookie', login.headers['set-cookie'][0] as string).set('x-csrf-token', login.body.data.csrfToken as string)
      .send({ personId, salaParticipationId: f.participation.id, date: f.body.date, scheduleSlotId: f.body.scheduleSlotId, startTime: f.body.startTime, serviceTypeId: f.muscle.id }).expect(201);
    expect(created.body.data).toMatchObject({ personId, serviceTypeId: f.muscle.id });
    expect(await prisma.salaPayment.count({ where: { personId } })).toBe(0);
  });

  it('returns 404 for all removed fixed writing routes even with a valid Portal session', async () => {
    const f = await fixture();
    const fixed = await sala.createFixed({ personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, startTime: '09:00', startDate: f.body.startDate });
    for (const path of ['fixed-bookings', `fixed-bookings/${fixed.id}/change`, `fixed-bookings/${fixed.id}/end`]) {
      await request(app.getHttpServer()).post(`/api/portal/sala/${path}`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).send(f.body).expect(404);
    }
    expect(await prisma.fixedSalaBooking.findUnique({ where: { id: fixed.id }, include: { scheduleSlot: true, serviceType: true } })).toEqual(fixed);
    expect(await prisma.salaPayment.count({ where: { personId } })).toBe(0);
  });

  async function fixedFixture(date = '2026-10-20') {
    // Freeze Sala's unpaid projection too; Portal start boundaries use reservationNow.
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    jest.setSystemTime(new Date('2026-10-16T11:00:00Z'));
    const f = await fixture(date);
    const fixed = await sala.createFixed({ personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, serviceTypeId: f.muscle.id, startTime: '10:00', startDate: date });
    const cancelDate = (target = date, id = fixed.id) => request(app.getHttpServer()).post(`/api/portal/sala/fixed-bookings/${id}/occurrences/${target}/cancel`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf);
    return { ...f, fixed, cancelDate };
  }
  it.each([false, true])('cancels one future fixed date, preserves recurrence and releases only its capacity (paid=%s)', async paid => {
    const f = await fixedFixture();
    if (paid) await payment('2026-10-20');
    const before = await prisma.fixedSalaBooking.findUniqueOrThrow({ where: { id: f.fixed.id } });
    expect(await sala.fixedOccurrenceStates(personId, ['2026-10-20'])).toEqual([expect.objectContaining({ status: paid ? 'RESERVED' : 'PENDING_PAYMENT' })]);
    const occupied = (date: string) => sala.availability(date).then(rows => rows.filter(row => row.startTime >= '10:00' && row.startTime < '11:00').map(row => row.reserved));
    expect(await occupied('2026-10-20')).toEqual([1, 1, 1, 1]);
    const response = await f.cancelDate().expect(200);
    expect(response.body.data).toEqual({ id: expect.any(String), fixedSalaBookingId: f.fixed.id, date: '2026-10-20', status: 'CANCELLED' });
    expect(await prisma.fixedSalaBooking.findUniqueOrThrow({ where: { id: f.fixed.id } })).toEqual(before);
    expect(await occupied('2026-10-20')).toEqual([0, 0, 0, 0]);
    expect(await occupied('2026-10-27')).toEqual([1, 1, 1, 1]);
    expect(await sala.fixedOccurrenceStates(personId, ['2026-10-20', '2026-10-27'])).toEqual([
      expect.objectContaining({ date: '2026-10-20', status: 'CANCELLED', cancelledForNonPayment: false }),
      expect.objectContaining({ date: '2026-10-27', status: paid ? 'RESERVED' : 'PENDING_PAYMENT' }),
    ]);
    expect((await f.cancelDate().expect(200)).body).toEqual(response.body);
    expect(await prisma.salaOccurrence.count({ where: { fixedSalaBookingId: f.fixed.id } })).toBe(1);
    expect(await prisma.salaOccurrence.findFirstOrThrow({ where: { fixedSalaBookingId: f.fixed.id } })).toMatchObject({ createdBy: null, lastModifiedBy: null, cancelledForNonPaymentAt: null });
  });
  it.each(['12:59:59Z', '13:00:00Z', '13:00:01Z'])('enforces the exact fixed occurrence start at UTC %s', async time => {
    const f = await fixedFixture('2026-10-16');
    reservationNow.mockReturnValue(new Date(`2026-10-16T${time}`));
    const allowed = time === '12:59:59Z';
    const result = await f.cancelDate().expect(allowed ? 200 : 409);
    if (!allowed) expect(result.body.code).toBe('PORTAL_FIXED_OCCURRENCE_STARTED');
    expect(await prisma.salaOccurrence.count({ where: { personId } })).toBe(allowed ? 1 : 0);
  });
  it.each(['2026-10-21', '2026-10-13', '2026-11-03', '2026-02-30', 'invalid'])('rejects invalid fixed occurrence date %s without materialization', async date => {
    const f = await fixedFixture();
    await prisma.fixedSalaBooking.update({ where: { id: f.fixed.id }, data: { endDate: new Date('2026-10-27') } });
    expect((await f.cancelDate(date).expect(400)).body.code).toBe('PORTAL_FIXED_OCCURRENCE_INVALID');
    expect(await prisma.salaOccurrence.count({ where: { personId } })).toBe(0);
  });
  it('checks ownership and CSRF without altering the booking', async () => {
    const f = await fixedFixture();
    const other = await prisma.person.create({ data: { firstName: 'Otra', lastName: 'Sintética', dni: '88990011', normalizedDni: '88990011', phone: '3515550000', birthDate: new Date('1990-01-01') } });
    try {
      await prisma.fixedSalaBooking.update({ where: { id: f.fixed.id }, data: { personId: other.id } });
      const before = await prisma.fixedSalaBooking.findUniqueOrThrow({ where: { id: f.fixed.id } });
      expect((await f.cancelDate().expect(403)).body.code).toBe('PORTAL_RESOURCE_FORBIDDEN');
      expect(await prisma.fixedSalaBooking.findUniqueOrThrow({ where: { id: f.fixed.id } })).toEqual(before);
      expect(await prisma.salaOccurrence.count({ where: { fixedSalaBookingId: f.fixed.id } })).toBe(0);
      await request(app.getHttpServer()).post(`/api/portal/sala/fixed-bookings/${f.fixed.id}/occurrences/2026-10-20/cancel`).set('Cookie', f.cookie).expect(403);
    } finally {
      await prisma.fixedSalaBooking.update({ where: { id: f.fixed.id }, data: { personId } });
      await prisma.person.delete({ where: { id: other.id } });
    }
  });
  it.each(['RESERVED', 'ATTENDED', 'ABSENT', 'CANCELLED'] as const)('handles materialized %s without losing provenance or correcting attendance', async status => {
    const f = await fixedFixture();
    const occurrence = await prisma.salaOccurrence.create({ data: { personId, scheduleSlotId: windowId, fixedSalaBookingId: f.fixed.id, date: new Date('2026-10-20'), origin: 'FIXED', status, createdBy: professorId, lastModifiedBy: professorId, cancelledForNonPaymentAt: status === 'CANCELLED' ? new Date('2026-10-01') : null } });
    const allowed = status === 'RESERVED' || status === 'CANCELLED';
    const result = await f.cancelDate().expect(allowed ? 200 : 409);
    if (!allowed) expect(result.body.code).toBe('PORTAL_FIXED_OCCURRENCE_NOT_CANCELLABLE');
    const stored = await prisma.salaOccurrence.findUniqueOrThrow({ where: { id: occurrence.id } });
    if (status === 'RESERVED') expect(stored).toMatchObject({ status: 'CANCELLED', createdBy: professorId, lastModifiedBy: null, cancelledForNonPaymentAt: null });
    else expect(stored).toEqual(occurrence);
  });
  it('serializes simultaneous cancellation requests into a single occurrence', async () => {
    const f = await fixedFixture();
    const results = await Promise.all([f.cancelDate(), f.cancelDate()]);
    expect(results.map(result => result.status)).toEqual([200, 200]);
    expect(results[0]!.body).toEqual(results[1]!.body);
    expect(await prisma.salaOccurrence.count({ where: { fixedSalaBookingId: f.fixed.id } })).toBe(1);
  });
  it('projects a cancelled future fixed date until its exact start and keeps the recurring configuration', async () => {
    const f = await fixedFixture('2026-10-16');
    await f.cancelDate().expect(200);
    const projection = () => request(app.getHttpServer()).get('/api/portal/sala').set('Cookie', f.cookie).expect(200);
    reservationNow.mockReturnValue(new Date('2026-10-16T12:59:59Z'));
    expect((await projection()).body.data.fixedOccurrences).toEqual(expect.arrayContaining([expect.objectContaining({ date: '2026-10-16', status: 'CANCELLED' })]));
    for (const time of ['13:00:00Z', '13:00:01Z']) {
      reservationNow.mockReturnValue(new Date(`2026-10-16T${time}`));
      const result = (await projection()).body.data;
      expect(result.fixedOccurrences.some((item: { date: string }) => item.date === '2026-10-16')).toBe(false);
      expect(result.fixed).toEqual([expect.objectContaining({ id: f.fixed.id, endDate: null })]);
    }
  });

  it.each([
    ['09:59:59', 200], ['10:00:00', 403], ['10:00:01', 403],
  ])('cancels a same-day reservation only before the actual start: %s', async (time, status) => {
    operationalDate.mockReturnValue('2026-10-20');
    const f = await fixture('2026-10-20');
    const row = await sala.createReservation({ personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, serviceTypeId: f.muscle.id, date: '2026-10-20', startTime: '10:00' });
    reservationNow.mockReturnValue(new Date(`2026-10-20T${time}-03:00`));
    const response = await request(app.getHttpServer()).post(`/api/portal/sala/reservations/${row.id}/cancel`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).expect(status);
    const persisted = await prisma.oneOffReservation.findUniqueOrThrow({ where: { id: row.id } });
    if (status === 200) expect(persisted.cancelledAt).not.toBeNull();
    else { expect(response.body.code).toBe('PORTAL_RESOURCE_FORBIDDEN'); expect(persisted.cancelledAt).toBeNull(); }
  });
  it('keeps future reservations cancelable, including historical schedule-time fallback', async () => {
    operationalDate.mockReturnValue('2026-10-20');
    const f = await fixture('2026-10-21');
    const row = await sala.createReservation({ personId, salaParticipationId: f.participation.id, scheduleSlotId: windowId, serviceTypeId: f.muscle.id, date: '2026-10-21', startTime: '10:00' });
    await prisma.oneOffReservation.update({ where: { id: row.id }, data: { startTime: null } });
    reservationNow.mockReturnValue(new Date('2026-10-20T10:00:00-03:00'));
    await request(app.getHttpServer()).post(`/api/portal/sala/reservations/${row.id}/cancel`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).expect(200);
    expect((await prisma.oneOffReservation.findUniqueOrThrow({ where: { id: row.id } })).cancelledAt).not.toBeNull();
  });
  it('does not reveal or cancel another person reservation', async () => {
    operationalDate.mockReturnValue('2026-10-20');
    const f = await fixture('2026-10-20');
    const dni = crypto.randomUUID();
    const other = await prisma.person.create({ data: { firstName: 'Otra', lastName: 'Persona sintética', dni, normalizedDni: dni, phone: '3515550000', birthDate: new Date('1990-01-01') } });
    try {
      const participation = await sala.join({ personId: other.id, mainProfessorId: professorId, planId, startDate: '2020-01-01' });
      const row = await sala.createReservation({ personId: other.id, salaParticipationId: participation.id, scheduleSlotId: windowId, serviceTypeId: f.muscle.id, date: '2026-10-20', startTime: '10:00' });
      reservationNow.mockReturnValue(new Date('2026-10-20T09:59:59-03:00'));
      const response = await request(app.getHttpServer()).post(`/api/portal/sala/reservations/${row.id}/cancel`).set('Cookie', f.cookie).set('x-csrf-token', f.csrf).expect(403);
      expect(response.body.code).toBe('PORTAL_RESOURCE_FORBIDDEN');
      expect((await prisma.oneOffReservation.findUniqueOrThrow({ where: { id: row.id } })).cancelledAt).toBeNull();
    } finally {
      await prisma.oneOffReservation.deleteMany({ where: { personId: other.id } });
      await prisma.salaParticipation.deleteMany({ where: { personId: other.id } });
      await prisma.person.delete({ where: { id: other.id } });
    }
  });

});

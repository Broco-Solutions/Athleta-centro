import type { PortalSalaAnnouncementDto, SalaAnnouncementParticipantDto, SalaAnnouncementResponsesDto, SalaAnnouncementDto, SalaAnnouncementResponseDto, UpdateSalaAnnouncementDto } from './sala.dto';
import { extractYouTubeVideoId, YOUTUBE_VIDEO_URL_ERROR } from '@athleta/contracts/youtube-video';
import type { InternalActor } from '../auth/permissions.guard';
import { personNotFound, supervisesOnlineStudents, visibleOnlineStudents } from '../people/online-student-access';
import type { ChangeStudentModalityDto, OnlineStudentEnrollmentDto } from './sala.dto';
import { UpdateActiveRoutineExercisesDto, UpdateScheduledRoutineDto } from './sala.dto';
import { routinePresentation, routineForDate, routineAllowsMonth, routineFollowUp, routinePeriods } from './routine-periods';
import { HealthDeclarationService } from './health-declaration/health-declaration.service';
import { TrainingRecordService } from './training-record.service';
import { BadRequestException, ForbiddenException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { FinancialAdjustmentKind, Prisma, Role, RoutineStatus, SalaChargeKind, SalaOccurrenceOrigin, SalaOccurrenceStatus, SalaScheduleExceptionType, InternalUserStatus, SalaWeekday } from '@prisma/client';
import { PeopleService } from '../people/people.service';
import { PrismaService } from '../prisma/prisma.service';
import { FinanceCatalogService } from '../finance/finance.service';
import type { ReassignFixedOccurrenceDto, SalaStudentListItemDto, SalaDashboardDto, SalaDashboardPersonDto, JoinSpontaneousSalaDto, CreateSpontaneousSalaStudentDto, SalaPaymentDto, CreateSalaStudentDto, ChangeFixedBookingDto, ExerciseDefinitionDto, FixedBookingDto, OneOffReservationDto, OccurrenceReferenceDto, CheckInByDniDto, CorrectPhysicalEvaluationDto, PhysicalTestResultDto, PhysicalEvaluationDto, PhysicalTestDefinitionDto, PlanDto, RoutineTemplateDto, RoutineDayDto, ReplaceRoutineDto, ReplaceScheduleSlotDto, ReplaceWeeklyScheduleDto, SalaServiceTypeDto, ScheduleExceptionDto, ScheduleSlotDto, SpontaneousOccurrenceDto, UpdateSalaConfigurationDto } from './sala.dto';
const announcementInclude = {
  createdBy: { select: { firstName: true, lastName: true } },
  _count: { select: { responses: true } },
} satisfies Prisma.SalaAnnouncementInclude;
type AnnouncementWithCreator = Prisma.SalaAnnouncementGetPayload<{ include: typeof announcementInclude }>;

const inPersonPlan = { isOnline: false };
const activeInPerson = { endDate: null, plan: inPersonPlan } satisfies Prisma.SalaParticipationWhereInput;
const participantName = { id: true, firstName: true, lastName: true } satisfies Prisma.PersonSelect;
const participantCollator = new Intl.Collator('es-AR');

const paymentActorSelect = { id: true, firstName: true, lastName: true } satisfies Prisma.InternalUserSelect;
const paymentResponseInclude = {
  paymentMethod: true,
  allocations: true,
  registeredBy: { select: paymentActorSelect },
  reversal: { include: { registeredBy: { select: paymentActorSelect } } },
} satisfies Prisma.SalaPaymentInclude;
const physicalTestSelect = { id: true, name: true, type: true, description: true, isActive: true } satisfies Prisma.PhysicalTestDefinitionSelect;
const physicalEvaluationSelect = {
  id: true, personId: true, salaParticipationId: true, professorId: true, evaluationDate: true, observation: true,
  professor: { select: { id: true, firstName: true, lastName: true } },
  results: { select: { id: true, testDefinitionId: true, resultText: true, testDefinition: { select: physicalTestSelect } }, orderBy: { id: 'asc' } },
} satisfies Prisma.PhysicalEvaluationSelect;
const SALA_DEFAULT_DURATION_MINUTES = 60;
const eligibleProfessorWhere = { status: InternalUserStatus.ACTIVE, roles: { some: { role: Role.PROFESSOR } } } satisfies Prisma.InternalUserWhereInput;
const planServicesInclude = {
  services: {
    include: { serviceType: { select: { id: true, name: true, durationMinutes: true, isSelectable: true } } },
    orderBy: { serviceType: { name: 'asc' } },
  },
} satisfies Prisma.SalaPlanInclude;
type PlanWithServices = Prisma.SalaPlanGetPayload<{ include: typeof planServicesInclude }>;
@Injectable()
export class SalaService {
  constructor(private readonly prisma: PrismaService, private readonly financeCatalog: FinanceCatalogService, private readonly people: PeopleService, private readonly health: HealthDeclarationService, private readonly training: TrainingRecordService) {}

  async listAnnouncements() {
    const announcements = await this.prisma.salaAnnouncement.findMany({
      include: announcementInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const today = this.todayOperational();
    return announcements.map(announcement => this.announcementResponse(announcement, today));
  }

  activeInPersonMembership(personId: string, client: Prisma.TransactionClient = this.prisma) {
    return client.salaParticipation.findFirst({ where: { personId, ...activeInPerson }, select: { id: true } });
  }

  async listPortalAnnouncements(personId: string): Promise<PortalSalaAnnouncementDto[]> {
    const announcements = await this.prisma.salaAnnouncement.findMany({
      where: { withdrawnAt: null, expiresOn: { gte: this.date(this.todayOperational()) } },
      select: {
        id: true, title: true, description: true, eventDate: true, eventTime: true, expiresOn: true,
        requiresParticipation: true,
        responses: { where: { personId }, select: { participates: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return announcements.map(({ id, title, description, eventDate, eventTime, expiresOn, requiresParticipation, responses }) => ({
      id, title, description, requiresParticipation,
      eventDate: eventDate?.toISOString().slice(0, 10) ?? null,
      eventTime: eventTime?.toISOString().slice(11, 16) ?? null,
      expiresOn: expiresOn.toISOString().slice(0, 10),
      participates: requiresParticipation ? responses[0]?.participates ?? null : null,
    }));
  }

  async savePortalAnnouncementResponse(id: string, personId: string, participates: boolean) {
    return this.prisma.$transaction(async tx => {
      const membership = await this.activeInPersonMembership(personId, tx);
      if (membership) await this.lockParticipations(tx, [membership.id]);
      if (!membership || !(await tx.salaParticipation.findUnique({
        where: { id: membership.id, personId, ...activeInPerson }, select: { id: true },
      }))) {
        throw new ForbiddenException({ code: 'SALA_ANNOUNCEMENT_IN_PERSON_REQUIRED', message: 'Solo los alumnos presenciales activos pueden responder.' });
      }
      const { current } = await this.lockActiveAnnouncement(tx, id);
      this.assertAnnouncementRequestsParticipation(current.requiresParticipation);
      return tx.salaAnnouncementResponse.upsert({
        where: { announcementId_personId: { announcementId: id, personId } },
        create: { announcementId: id, personId, participates },
        update: { participates },
        select: { participates: true },
      });
    });
  }

  async listAnnouncementResponses(id: string): Promise<SalaAnnouncementResponsesDto> {
    return this.prisma.$transaction(async tx => {
      const announcement = await tx.salaAnnouncement.findUnique({
        where: { id }, select: { expiresOn: true, withdrawnAt: true, requiresParticipation: true },
      });
      if (!announcement) throw this.announcementNotFound();
      this.assertAnnouncementRequestsParticipation(announcement.requiresParticipation);

      const { withdrawnAt, expiresOn } = announcement;
      const today = this.date(this.todayOperational());
      const withdrawalDate = withdrawnAt ? this.date(this.todayOperational(withdrawnAt)) : null;
      const closedOn = withdrawalDate && withdrawalDate <= expiresOn ? withdrawalDate : expiresOn;
      const membership: Prisma.SalaParticipationWhereInput = withdrawnAt || expiresOn < today
        ? {
          plan: inPersonPlan,
          startDate: { lte: closedOn },
          AND: [
            { OR: [{ endDate: null }, { endDate: { gte: closedOn } }] },
            ...(withdrawnAt && withdrawalDate?.getTime() === closedOn.getTime()
              ? [{ OR: [{ startDate: { lt: closedOn } }, { createdAt: { lte: withdrawnAt } }] }]
              : []),
          ],
        }
        : activeInPerson;

      const responses = await tx.salaAnnouncementResponse.findMany({
        where: { announcementId: id },
        select: { participates: true, updatedAt: true, person: { select: participantName } },
      });
      const pendingPeople = await tx.person.findMany({
        where: {
          salaParticipations: { some: membership },
          salaAnnouncementResponses: { none: { announcementId: id } },
        },
        select: participantName,
      });
      const participants: SalaAnnouncementParticipantDto[] = [];
      const nonParticipants: SalaAnnouncementParticipantDto[] = [];
      const toParticipant = ({ id: personId, firstName, lastName }: Prisma.PersonGetPayload<{ select: typeof participantName }>, respondedAt: Date | null) =>
        ({ personId, firstName, lastName, respondedAt: respondedAt?.toISOString() ?? null });
      const pending = pendingPeople.map(person => toParticipant(person, null));
      for (const response of responses) {
        (response.participates ? participants : nonParticipants).push(toParticipant(response.person, response.updatedAt));
      }
      for (const group of [participants, nonParticipants, pending]) {
        group.sort((a, b) => participantCollator.compare(a.lastName, b.lastName)
          || participantCollator.compare(a.firstName, b.firstName) || a.personId.localeCompare(b.personId));
      }
      return {
        participants, nonParticipants, pending,
        participantsCount: participants.length,
        nonParticipantsCount: nonParticipants.length,
        pendingCount: pending.length,
        total: participants.length + nonParticipants.length + pending.length,
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private assertAnnouncementRequestsParticipation(requiresParticipation: boolean) {
    if (!requiresParticipation) {
      throw new ConflictException({ code: 'SALA_ANNOUNCEMENT_PARTICIPATION_NOT_REQUESTED', message: 'Esta publicación no solicita confirmación de participación.' });
    }
  }

  private announcementNotFound() {
    return new NotFoundException({ code: 'SALA_ANNOUNCEMENT_NOT_FOUND', message: 'No encontramos la publicación.' });
  }

  async createAnnouncement(input: SalaAnnouncementDto, createdById: string) {
    const today = this.todayOperational();
    this.assertAnnouncementExpiry(input.expiresOn, today);
    const dates = this.announcementEventFields(input);
    const announcement = await this.prisma.salaAnnouncement.create({
      data: {
        ...dates,
        title: input.title,
        description: input.description,
        expiresOn: this.date(input.expiresOn),
        requiresParticipation: input.requiresParticipation ?? false,
        createdById,
      },
      include: announcementInclude,
    });
    return this.announcementResponse(announcement, this.todayOperational());
  }

  async updateAnnouncement(id: string, input: UpdateSalaAnnouncementDto) {
    return this.prisma.$transaction(async tx => {
      const { current, now, today } = await this.lockActiveAnnouncement(tx, id);
      if (input.expiresOn !== undefined) this.assertAnnouncementExpiry(input.expiresOn, today);
      if (input.requiresParticipation === false && current.requiresParticipation
        && await tx.salaAnnouncementResponse.findFirst({ where: { announcementId: id }, select: { personId: true } })) {
        throw new ConflictException({
          code: 'SALA_ANNOUNCEMENT_HAS_RESPONSES',
          message: 'No podés desactivar la confirmación de participación porque esta publicación ya tiene respuestas registradas.',
        });
      }
      const dates = this.announcementEventFields(input, current);
      const announcement = await tx.salaAnnouncement.update({
        where: { id },
        data: {
          ...dates,
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.expiresOn === undefined ? {} : { expiresOn: this.date(input.expiresOn) }),
          ...(input.requiresParticipation === undefined ? {} : { requiresParticipation: input.requiresParticipation }),
          updatedAt: now,
        },
        include: announcementInclude,
      });
      return this.announcementResponse(announcement, today);
    });
  }

  async withdrawAnnouncement(id: string) {
    return this.prisma.$transaction(async tx => {
      const { now, today } = await this.lockActiveAnnouncement(tx, id);
      const announcement = await tx.salaAnnouncement.update({
        where: { id }, data: { withdrawnAt: now, updatedAt: now }, include: announcementInclude,
      });
      return this.announcementResponse(announcement, today);
    });
  }

  private async lockActiveAnnouncement(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT id FROM sala_announcements WHERE id = ${id}::uuid FOR UPDATE`;
    const current = await tx.salaAnnouncement.findUnique({ where: { id } });
    if (!current) {
      throw this.announcementNotFound();
    }
    const now = new Date();
    const today = this.todayOperational(now);
    if (current.withdrawnAt || current.expiresOn < this.date(today)) {
      throw new ConflictException({ code: 'SALA_ANNOUNCEMENT_READ_ONLY', message: 'Solo se pueden modificar publicaciones vigentes.' });
    }
    return { current, now, today };
  }

  private assertAnnouncementExpiry(expiresOn: string, today: string) {
    if (expiresOn < today) {
      throw new BadRequestException({ code: 'SALA_ANNOUNCEMENT_EXPIRY_PAST', message: 'La fecha de vencimiento no puede ser anterior a hoy.' });
    }
  }

  private announcementEventFields(input: UpdateSalaAnnouncementDto, current?: { eventDate: Date | null; eventTime: Date | null }) {
    const eventDate = input.eventDate === undefined ? current?.eventDate : input.eventDate === null ? null : this.date(input.eventDate);
    const eventTime = input.eventTime === undefined ? current?.eventTime : input.eventTime === null ? null : this.time(input.eventTime);
    if (eventTime && !eventDate) {
      throw new BadRequestException({ code: 'SALA_ANNOUNCEMENT_EVENT_DATE_REQUIRED', message: 'Ingresá una fecha para indicar la hora del evento.' });
    }
    return {
      eventDate: eventDate ?? null,
      eventTime: eventTime ?? null,
    };
  }

  private announcementResponse(announcement: AnnouncementWithCreator, today: string): SalaAnnouncementResponseDto {
    const { id, title, description, eventDate, eventTime, expiresOn, requiresParticipation, createdBy, createdAt, updatedAt, withdrawnAt } = announcement;
    const expiry = expiresOn.toISOString().slice(0, 10);
    return {
      id, title, description, requiresParticipation, createdBy, hasResponses: announcement._count.responses > 0,
      eventDate: eventDate?.toISOString().slice(0, 10) ?? null,
      eventTime: eventTime?.toISOString().slice(11, 16) ?? null,
      expiresOn: expiry,
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
      withdrawnAt: withdrawnAt?.toISOString() ?? null,
      status: withdrawnAt ? 'WITHDRAWN' : expiry < today ? 'EXPIRED' : 'ACTIVE',
    };
  }

  registerPaperHealthDeclaration(personId: string, signedOn: string, actorId: string) { return this.health.registerPaper(personId, signedOn, actorId); }
  healthDeclarationStatus(personId: string) { return this.health.status(personId); }
  healthDeclarationHistory(personId: string) { return this.health.history(personId, true); }
  healthDeclarationDetail(personId: string, id: string) { return this.health.detail(personId, id); }

  addCalendarMonthClamped(date: Date): Date {
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay)));
  }

  paymentCoversDate(payment: { coverageStartDate: Date; coverageEndDate: Date; createdAt: Date; reversal?: { createdAt: Date } | null }, date: Date, activityStart?: Date): boolean {
    if (payment.coverageStartDate > date || payment.coverageEndDate < date) return false;
    if (activityStart && activityStart <= new Date()) {
      return payment.createdAt <= activityStart && (!payment.reversal || payment.reversal.createdAt > activityStart);
    }
    return !payment.reversal;
  }

  continuousValidityEnd(payments: Array<{ coverageStartDate: Date; coverageEndDate: Date; reversal?: unknown }>, referenceDate: Date): Date | null {
    const ordered = payments.filter(payment => !payment.reversal).sort((a, b) => a.coverageStartDate.getTime() - b.coverageStartDate.getTime());
    let end: Date | null = null;
    for (const payment of ordered) {
      if (!end) {
        if (payment.coverageStartDate <= referenceDate && referenceDate <= payment.coverageEndDate) end = payment.coverageEndDate;
      } else if (payment.coverageStartDate.getTime() <= end.getTime() + 86_400_000) {
        if (payment.coverageEndDate > end) end = payment.coverageEndDate;
      } else break;
    }
    return end;
  }

  async validity(personId: string, referenceDate = this.todayOperational()) {
    const payments = await this.prisma.salaPayment.findMany({ where: { personId, reversal: null, coverageEndDate: { gte: this.date(referenceDate) } } });
    const end = this.continuousValidityEnd(payments, this.date(referenceDate));
    return { hasValidAccess: end !== null, validUntil: end?.toISOString().slice(0, 10) ?? null };
  }
  listPaymentMethods() { return this.financeCatalog.listSelectable(); }
  async listPayments(personId: string) {
    const payments = await this.prisma.salaPayment.findMany({ where: { personId }, include: paymentResponseInclude, orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }] });
    return payments.map(payment => this.paymentResponse(payment));
  }
  private paymentResponse(payment: Prisma.SalaPaymentGetPayload<{ include: typeof paymentResponseInclude }>) {
    return { ...payment, paidAt: payment.paidAt.toISOString().slice(0, 10), coverageStartDate: payment.coverageStartDate.toISOString().slice(0, 10), coverageEndDate: payment.coverageEndDate.toISOString().slice(0, 10), amount: payment.amount.toString(), planName: payment.planNameSnapshot };
  }
  async createPayment(input: SalaPaymentDto, actorId: string, { canManagePayment } = { canManagePayment: true }) {
    input = { ...input, personId: input.personId.toLowerCase(), planId: input.planId.toLowerCase(), paymentMethodId: input.paymentMethodId.toLowerCase(), operationId: input.operationId.toLowerCase() };
    this.validatePaidAt(input.paidAt);
    const amount = this.positiveMoney(input.amount, 'SALA_PAYMENT_AMOUNT_INVALID');
    const payment = await this.prisma.$transaction(async (tx) => {
      await this.lockPaymentPerson(tx, input.personId);
      const existing = await tx.salaPayment.findUnique({ where: { operationId: input.operationId }, include: paymentResponseInclude });
      if (existing) {
        const allocations = input.allocations ?? [];
        if (existing.personId !== input.personId || existing.planId !== input.planId || existing.paidAt.toISOString().slice(0, 10) !== input.paidAt || !existing.amount.equals(amount) || existing.paymentMethodId !== input.paymentMethodId || existing.adjustmentReason !== (input.adjustmentReason?.trim() || null) || existing.allocations.length !== allocations.length || allocations.some(allocation => !existing.allocations.some(old => old.chargeId === allocation.chargeId && old.operationId === allocation.operationId && old.amount.equals(allocation.amount)))) {
          throw new ConflictException({ code: 'SALA_PAYMENT_OPERATION_CONFLICT', message: 'El operationId ya pertenece a otro pago.' });
        }
        return existing;
      }
      const participation = await tx.salaParticipation.findFirst({ where: { personId: input.personId, endDate: null }, include: { plan: true } });
      if (!participation) {
        this.assertInternalBilling(Boolean(await tx.onlineStudent.findFirst({ where: { personId: input.personId, endDate: null }, select: { id: true } })));
        throw new BadRequestException({ code: 'SALA_PARTICIPATION_REQUIRED', message: 'Se necesita una participación activa de Sala para registrar pagos.' });
      }
      this.assertInternalBilling(participation.plan.isOnline);
      const plan = await this.selectPlanForAssignment(tx, input.planId);
      this.assertInternalBilling(plan?.isOnline);
      await this.assertPaymentMethodSelectable(tx, input.paymentMethodId);
      if (!plan?.isSelectable) throw new BadRequestException({ code: 'SALA_PLAN_INVALID', message: 'El Plan ya no está disponible.' });
      if (!canManagePayment && (!amount.equals(plan.monthlyAmount) || input.adjustmentReason?.trim())) throw new ForbiddenException({ code: 'SALA_PAYMENT_AMOUNT_ADJUSTMENT_FORBIDDEN', message: 'La renovación debe utilizar el precio actual del Plan, sin ajustes.' });
      if (canManagePayment) this.validatePaymentAdjustment(amount, plan.monthlyAmount, input.adjustmentReason);
      const paidAt = this.date(input.paidAt);
      const payments = await tx.salaPayment.findMany({ where: { personId: input.personId, reversal: null, coverageEndDate: { gte: paidAt } } });
      const currentEnd = this.continuousValidityEnd(payments, paidAt);
      const coverageStartDate = currentEnd ? new Date(currentEnd.getTime() + 86_400_000) : paidAt;
      const coverageEndDate = this.addCalendarMonthClamped(currentEnd ?? paidAt);
      await this.validateSalaAllocations(tx, input.personId, amount, input.allocations ?? []);
      if (plan.id !== participation.planId) await this.updateParticipationPlanWithinTransaction(tx, participation.id, plan.id);
      return tx.salaPayment.create({ data: {
        personId: input.personId, planId: plan.id, planNameSnapshot: plan.name,
        paidAt, year: paidAt.getUTCFullYear(), month: paidAt.getUTCMonth() + 1,
        coverageStartDate, coverageEndDate, amount, paymentMethodId: input.paymentMethodId,
        registeredById: actorId, operationId: input.operationId, adjustmentReason: input.adjustmentReason?.trim() || null,
        allocations: { create: input.allocations ?? [] },
      }, include: paymentResponseInclude });
    });
    return this.paymentResponse(payment);
  }
  private assertInternalBilling(isOnline: boolean | undefined): void {
    if (isOnline) throw new BadRequestException({
      code: 'SALA_ONLINE_EXTERNAL_BILLING',
      message: 'Los cobros de alumnos online se gestionan fuera de Athleta Manager.',
    });
  }

  assertInPersonBooking(isOnline: boolean): void {
    if (isOnline) throw new BadRequestException({
      code: 'SALA_ONLINE_NO_IN_PERSON_BOOKING',
      message: 'La modalidad Online no utiliza turnos presenciales.',
    });
  }

  private validatePaymentAdjustment(amount: Prisma.Decimal, proposedAmount: Prisma.Decimal, reason?: string): void {
    if (!amount.equals(proposedAmount) && !reason?.trim()) {
      throw new BadRequestException({ code: 'SALA_PAYMENT_ADJUSTMENT_REASON_REQUIRED', message: 'Indicá un motivo de ajuste cuando el importe difiere del precio actual del Plan.' });
    }
  }
  private async lockPaymentPerson(tx: Prisma.TransactionClient, personId: string): Promise<void> {
    const lockPersonId = personId.toLowerCase();
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockPersonId}, 0))`;
  }
  private validatePaidAt(paidAt: string): void {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidAt) || Number.isNaN(new Date(`${paidAt}T00:00:00Z`).getTime()) || new Date(`${paidAt}T00:00:00Z`).toISOString().slice(0, 10) !== paidAt) throw new BadRequestException({ code: 'SALA_PAYMENT_DATE_INVALID', message: 'La fecha de cobro es inválida.' });
    if (paidAt > this.todayOperational()) throw new BadRequestException({ code: 'SALA_PAYMENT_DATE_FUTURE', message: 'Paid date cannot be future' });
  }
  private async assertPaymentMethodSelectable(tx: Prisma.TransactionClient, paymentMethodId: string): Promise<void> {
    const method = await tx.paymentMethod.findUnique({ where: { id: paymentMethodId } });
    if (!method || !method.isSelectable) throw new BadRequestException({ code: 'PAYMENT_METHOD_NOT_SELECTABLE', message: 'Payment method is not selectable' });
  }
  async reversePayment(id: string, reason: string, operationId: string, actorId: string) {
    const value = this.requiredReason(reason);
    return this.prisma.$transaction(async (tx) => {
      const reference = await tx.salaPayment.findUnique({ where: { id }, select: { personId: true } });
      if (!reference) throw new NotFoundException({ code: 'SALA_PAYMENT_NOT_FOUND', message: 'Payment not found' });
      await this.lockPaymentPerson(tx, reference.personId);
      const old = await tx.salaPaymentReversal.findUnique({ where: { operationId } });
      if (old) {
        if (old.paymentId !== id || old.reason !== value) throw new ConflictException({ code: 'SALA_PAYMENT_OPERATION_CONFLICT', message: 'El operationId ya pertenece a otra reversión.' });
        return old;
      }
      const payment = await tx.salaPayment.findUniqueOrThrow({ where: { id }, include: { reversal: true } });
      if (payment.reversal) throw new ConflictException({ code: 'SALA_PAYMENT_ALREADY_REVERSED', message: 'Payment was already reversed' });
      return tx.salaPaymentReversal.create({ data: { paymentId: id, reason: value, operationId, registeredById: actorId } });
    });
  }
  async createOpeningBalance(input: { personId: string; chargeDate: string; amount: string; concept?: string; reason: string; operationId: string }, actorId: string) {
    const amount = this.positiveMoney(input.amount, 'SALA_CHARGE_AMOUNT_INVALID');
    const reason = this.requiredReason(input.reason);
    return this.prisma.$transaction(async (tx) => {
      await this.lockPaymentPerson(tx, input.personId);
      const existing = await tx.salaCharge.findUnique({ where: { operationId: input.operationId }, include: { adjustments: true, allocations: true } });
      if (existing) return existing;
      const person = await tx.person.findUnique({ where: { id: input.personId }, select: { id: true } });
      if (!person) throw new NotFoundException({ code: 'PERSON_NOT_FOUND', message: 'Person not found' });
      const chargeDate = this.date(input.chargeDate);
      const privateStudent = await tx.onlineStudent.findFirst({
        where: { personId: input.personId }, select: { id: true },
      });
      const inPerson = privateStudent && await tx.salaParticipation.findFirst({
        where: { personId: input.personId, plan: { isOnline: false }, startDate: { lte: chargeDate }, OR: [{ endDate: null }, { endDate: { gte: chargeDate } }] },
        select: { id: true },
      });
      this.assertInternalBilling(Boolean(privateStudent && !inPerson));
      return tx.salaCharge.create({ data: { personId: input.personId, kind: SalaChargeKind.OPENING_BALANCE, chargeDate, concept: input.concept?.trim() || `Saldo inicial: ${reason}`, amount, operationId: input.operationId, createdById: actorId }, include: { adjustments: true, allocations: true } });
    });
  }
  async adjustCharge(id: string, input: { amount: string; reason: string; operationId: string }, actorId: string) {
    const amount = this.signedMoney(input.amount, 'SALA_CHARGE_ADJUSTMENT_AMOUNT_INVALID');
    const reason = this.requiredReason(input.reason);
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.salaChargeAdjustment.findUnique({ where: { operationId: input.operationId } });
      if (existing) return existing;
      await tx.$queryRaw`SELECT id FROM sala_charges WHERE id = ${id}::uuid FOR UPDATE`;
      const charge = await tx.salaCharge.findUnique({ where: { id }, include: { adjustments: true } });
      if (!charge) throw new NotFoundException({ code: 'SALA_CHARGE_NOT_FOUND', message: 'Charge not found' });
      const resulting = charge.adjustments.reduce((total, adjustment) => total.plus(adjustment.amount), charge.amount).plus(amount);
      if (resulting.lessThan(0)) throw new BadRequestException({ code: 'SALA_CHARGE_ADJUSTMENT_EXCEEDS_CHARGE', message: 'Adjustment cannot make a charge negative' });
      return tx.salaChargeAdjustment.create({ data: { chargeId: id, kind: FinancialAdjustmentKind.ADJUSTMENT, amount, reason, operationId: input.operationId, registeredById: actorId } });
    });
  }
  async reverseCharge(id: string, reason: string, operationId: string, actorId: string) {
    const value = this.requiredReason(reason);
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.salaChargeAdjustment.findUnique({ where: { operationId } });
      if (existing) return existing;
      await tx.$queryRaw`SELECT id FROM sala_charges WHERE id = ${id}::uuid FOR UPDATE`;
      const charge = await tx.salaCharge.findUnique({ where: { id }, include: { adjustments: true } });
      if (!charge) throw new NotFoundException({ code: 'SALA_CHARGE_NOT_FOUND', message: 'Charge not found' });
      if (charge.adjustments.some((adjustment) => adjustment.kind === FinancialAdjustmentKind.REVERSAL)) throw new ConflictException({ code: 'SALA_CHARGE_ALREADY_REVERSED', message: 'Charge was already reversed' });
      const current = charge.adjustments.reduce((total, adjustment) => total.plus(adjustment.amount), charge.amount);
      if (current.isZero()) throw new ConflictException({ code: 'SALA_CHARGE_ALREADY_ZERO', message: 'Charge has no amount to reverse' });
      return tx.salaChargeAdjustment.create({ data: { chargeId: id, kind: FinancialAdjustmentKind.REVERSAL, amount: current.negated(), reason: value, operationId, registeredById: actorId } });
    });
  }
  async account(personId: string) {
    const [person, charges, payments] = await Promise.all([
      this.prisma.person.findUnique({ where: { id: personId }, select: { id: true, firstName: true, lastName: true, dni: true } }),
      this.prisma.salaCharge.findMany({ where: { personId }, include: { adjustments: { orderBy: { createdAt: 'asc' } }, allocations: { where: { payment: { reversal: null } }, orderBy: { createdAt: 'asc' } } }, orderBy: [{ chargeDate: 'asc' }, { createdAt: 'asc' }] }),
      this.prisma.salaPayment.findMany({ where: { personId }, include: { paymentMethod: true, allocations: true, reversal: true }, orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }] }),
    ]);
    if (!person) throw new NotFoundException({ code: 'PERSON_NOT_FOUND', message: 'Person not found' });
    const chargeRows = charges.map((charge) => {
      const adjustedAmount = charge.adjustments.reduce((total, adjustment) => total.plus(adjustment.amount), charge.amount);
      const allocatedAmount = charge.allocations.reduce((total, allocation) => total.plus(allocation.amount), new Prisma.Decimal(0));
      const outstandingAmount = Prisma.Decimal.max(adjustedAmount.minus(allocatedAmount), 0);
      return { ...charge, amount: charge.amount.toString(), adjustedAmount: adjustedAmount.toString(), allocatedAmount: allocatedAmount.toString(), outstandingAmount: outstandingAmount.toString(), status: adjustedAmount.isZero() ? 'REVERSED' : outstandingAmount.isZero() ? 'SETTLED' : allocatedAmount.isZero() ? 'PENDING' : 'PARTIAL' };
    });
    const paymentRows = payments.map((payment) => {
      const allocatedAmount = payment.reversal ? new Prisma.Decimal(0) : payment.allocations.reduce((total, allocation) => total.plus(allocation.amount), new Prisma.Decimal(0));
      const creditAmount = payment.reversal ? new Prisma.Decimal(0) : payment.amount.minus(allocatedAmount);
      return { ...payment, amount: payment.amount.toString(), allocatedAmount: allocatedAmount.toString(), creditAmount: creditAmount.toString(), status: payment.reversal ? 'REVERSED' : 'ACTIVE' };
    });
    const chargesTotal = chargeRows.reduce((total, charge) => total.plus(charge.adjustedAmount), new Prisma.Decimal(0));
    const paymentsTotal = paymentRows.filter((payment) => payment.status === 'ACTIVE').reduce((total, payment) => total.plus(payment.amount), new Prisma.Decimal(0));
    const allocatedTotal = chargeRows.reduce((total, charge) => total.plus(charge.allocatedAmount), new Prisma.Decimal(0));
    return { person, summary: { charges: chargesTotal.toString(), payments: paymentsTotal.toString(), allocated: allocatedTotal.toString(), credit: Prisma.Decimal.max(paymentsTotal.minus(allocatedTotal), 0).toString(), balance: chargesTotal.minus(paymentsTotal).toString() }, charges: chargeRows, payments: paymentRows };
  }
  async configuration() { return (await this.prisma.salaConfiguration.findUnique({ where: { id: 'default' } })) ?? { id: 'default', generalCapacity: 10 }; }
  async updateConfiguration(input: UpdateSalaConfigurationDto) { return this.prisma.salaConfiguration.upsert({ where: { id: 'default' }, create: { id: 'default', generalCapacity: input.capacity }, update: { generalCapacity: input.capacity } }); }
  async listServiceTypes(includeRetired = false) { return this.prisma.salaServiceType.findMany({ where: includeRetired ? {} : { isSelectable: true }, orderBy: { name: 'asc' } }); }
  async createServiceType(input: SalaServiceTypeDto) { this.validateServiceDuration(input.durationMinutes); try { return await this.prisma.salaServiceType.create({ data: { name: input.name.trim(), normalizedName: this.normalizeName(input.name), durationMinutes: input.durationMinutes, isSelectable: input.isSelectable ?? true } }); } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException({ code: 'SALA_SERVICE_TYPE_DUPLICATE', message: 'A service with this name already exists' }); throw error; } }
  async updateServiceType(id: string, input: SalaServiceTypeDto) { this.validateServiceDuration(input.durationMinutes); try { return await this.prisma.salaServiceType.update({ where: { id }, data: { name: input.name.trim(), normalizedName: this.normalizeName(input.name), durationMinutes: input.durationMinutes, ...(input.isSelectable !== undefined ? { isSelectable: input.isSelectable } : {}) } }); } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw new NotFoundException({ code: 'SALA_SERVICE_TYPE_NOT_FOUND', message: 'Service not found' }); if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException({ code: 'SALA_SERVICE_TYPE_DUPLICATE', message: 'A service with this name already exists' }); throw error; } }
  async retireServiceType(id: string) { const service = await this.prisma.salaServiceType.findUnique({ where: { id }, select: { id: true } }); if (!service) throw new NotFoundException({ code: 'SALA_SERVICE_TYPE_NOT_FOUND', message: 'Service not found' }); return this.prisma.salaServiceType.update({ where: { id }, data: { isSelectable: false } }); }
  async listPersonServiceTypes(personId: string) {
    const participation = await this.prisma.salaParticipation.findFirst({
      where: { personId, endDate: null }, select: { planId: true },
    });
    if (!participation) return [];
    return this.prisma.salaServiceType.findMany({
      where: { isSelectable: true, plans: { some: { planId: participation.planId } } },
      select: { id: true, name: true, durationMinutes: true },
      orderBy: { name: 'asc' },
    });
  }
  async listPlans() {
    const plans = await this.prisma.salaPlan.findMany({ where: { isSelectable: true, isOnline: false }, include: planServicesInclude, orderBy: { name: 'asc' } });
    return plans.map((plan) => this.mapPlanServices(plan));
  }
  async createPlan(input: PlanDto) {
    if (input.isOnline) throw this.legacyOnlinePlan();
    const planTerms = this.planTerms(input);
    await this.assertPlanNameAvailable(input.name);
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (input.serviceTypeIds !== undefined) await this.assertPlanServicesAvailable(tx, input.serviceTypeIds);
        const plan = await tx.salaPlan.create({
          data: {
            name: input.name.trim(), ...planTerms, isSelectable: input.isSelectable ?? true,
            services: { create: (input.serviceTypeIds ?? []).map((serviceTypeId) => ({ serviceTypeId })) },
          },
          include: planServicesInclude,
        });
        return this.mapPlanServices(plan);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException({ code: 'SALA_PLAN_DUPLICATE', message: 'A plan with this name already exists' });
      throw error;
    }
  }
  async updatePlan(id: string, input: PlanDto) {
    await this.assertPlanNameAvailable(input.name, id);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM sala_plans WHERE id = ${id}::uuid FOR UPDATE`;
        const current = await tx.salaPlan.findUniqueOrThrow({ where: { id } });
        if (current.isOnline || input.isOnline) throw this.legacyOnlinePlan();
        const planTerms = this.planTerms(input);
        const serviceTypeIds = input.serviceTypeIds;
        if (serviceTypeIds !== undefined) await this.assertPlanServicesAvailable(tx, serviceTypeIds);
        const plan = await tx.salaPlan.update({
          where: { id },
          data: {
            name: input.name.trim(), ...planTerms,
            ...(input.isSelectable !== undefined ? { isSelectable: input.isSelectable } : {}),
            ...(serviceTypeIds !== undefined ? { services: { deleteMany: {}, create: serviceTypeIds.map((serviceTypeId) => ({ serviceTypeId })) } } : {}),
          },
          include: planServicesInclude,
        });
        return this.mapPlanServices(plan);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw new NotFoundException({ code: 'SALA_PLAN_NOT_FOUND', message: 'Plan not found' });
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException({ code: 'SALA_PLAN_DUPLICATE', message: 'A plan with this name already exists' });
      throw error;
    }
  }
  private legacyOnlinePlan() {
    return new BadRequestException({ code: 'SALA_ONLINE_PLAN_RETIRED', message: 'Registrá los alumnos online desde Alumnos. Los planes de Sala son presenciales.' });
  }

  private planTerms(input: PlanDto) {
    if (!Number.isInteger(input.monthlyAmount) || input.monthlyAmount == null || input.weeklySessions == null || !Number.isInteger(input.weeklySessions) || input.weeklySessions < 2 || input.weeklySessions > 5) {
      throw new BadRequestException({ code: 'SALA_IN_PERSON_PLAN_INVALID', message: 'Indicá el importe mensual y entre 2 y 5 sesiones por semana.' });
    }
    return { isOnline: false, monthlyAmount: input.monthlyAmount, weeklySessions: input.weeklySessions };
  }

  private async selectPlanForAssignment(tx: Prisma.TransactionClient, planId: string) {
    await tx.$queryRaw`SELECT id FROM sala_plans WHERE id = ${planId}::uuid FOR SHARE`;
    return tx.salaPlan.findUnique({ where: { id: planId } });
  }

  async retirePlan(id: string) { const plan = await this.prisma.salaPlan.findUnique({ where: { id }, select: { id: true } }); if (!plan) throw new NotFoundException({ code: 'SALA_PLAN_NOT_FOUND', message: 'Plan not found' }); return this.prisma.salaPlan.update({ where: { id }, data: { isSelectable: false } }); }
  async removeException(id: string) { try { return await this.prisma.salaScheduleException.delete({ where: { id } }); } catch { throw new NotFoundException({ code: 'SALA_EXCEPTION_NOT_FOUND', message: 'Exception not found' }); } }
  async listSlots() { return this.prisma.salaScheduleSlot.findMany({ where: { isActive: true }, include: { exceptions: true }, orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }] }); }
  async replaceWeeklySchedule(input: ReplaceWeeklyScheduleDto) {
    const desired = input.windows.map((window) => ({ ...window, start: this.time(window.startTime), duration: window.durationMinutes ?? 60 }));
    this.validateWeeklyWindows(desired);
    const effective = this.date(this.todayOperational());
    return this.prisma.$transaction(async (tx) => {
      const active = await tx.salaScheduleSlot.findMany({ where: { isActive: true } });
      const unchanged = new Set(active.filter((slot) => desired.some((window) => window.weekday === slot.weekday && this.minutes(window.start) === this.minutes(slot.startTime) && window.duration === slot.durationMinutes && (window.specificCapacity ?? null) === slot.specificCapacity)).map((slot) => slot.id));
      const retiring = active.filter((slot) => !unchanged.has(slot.id));
      if (retiring.length) {
        const ids = retiring.map((slot) => slot.id);
        await tx.fixedSalaBooking.updateMany({ where: { scheduleSlotId: { in: ids }, OR: [{ endDate: null }, { endDate: { gte: effective } }] }, data: { endDate: new Date(effective.getTime() - 86400000) } });
        await tx.oneOffReservation.updateMany({ where: { scheduleSlotId: { in: ids }, date: { gte: effective }, cancelledAt: null }, data: { cancelledAt: new Date() } });
        await tx.salaScheduleSlot.updateMany({ where: { id: { in: ids } }, data: { isActive: false, endedAt: effective } });
      }
      const created = [];
      for (const window of desired) {
        const isUnchanged = active.some((slot) => unchanged.has(slot.id) && slot.weekday === window.weekday && this.minutes(slot.startTime) === this.minutes(window.start));
        if (!isUnchanged) created.push(await tx.salaScheduleSlot.create({ data: { weekday: window.weekday, startTime: window.start, durationMinutes: window.duration, specificCapacity: window.specificCapacity ?? null, startsAt: effective } }));
      }
      return [...active.filter((slot) => unchanged.has(slot.id)), ...created];
    });
  }
  async updateSlot(id: string, input: ScheduleSlotDto) { const start = this.time(input.startTime); this.validateWindow(start, input.durationMinutes ?? 60); try { return await this.prisma.salaScheduleSlot.update({ where: { id }, data: { durationMinutes: input.durationMinutes ?? 60, specificCapacity: input.specificCapacity ?? null }, include: { exceptions: true } }); } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw new NotFoundException({ code: 'SALA_SCHEDULE_NOT_FOUND', message: 'Schedule slot not found' }); throw error; } }
  async replaceSlot(id: string, input: ReplaceScheduleSlotDto, failureAfterMutations = false) { const start = this.time(input.startTime); this.validateWindow(start, input.durationMinutes ?? 60); return this.prisma.$transaction(async (tx) => { const old = await tx.salaScheduleSlot.findUnique({ where: { id } }); if (!old || !old.isActive) throw new NotFoundException({ code: 'SALA_SCHEDULE_NOT_FOUND', message: 'Schedule slot not found' }); const effective = this.date(input.effectiveDate); await tx.fixedSalaBooking.updateMany({ where: { scheduleSlotId: id, OR: [{ endDate: null }, { endDate: { gte: effective } }] }, data: { endDate: new Date(effective.getTime() - 86400000) } }); await tx.oneOffReservation.updateMany({ where: { scheduleSlotId: id, date: { gte: effective }, cancelledAt: null }, data: { cancelledAt: new Date() } }); if (failureAfterMutations) throw new Error('SIMULATED_SCHEDULE_REPLACEMENT_FAILURE'); await tx.salaScheduleSlot.update({ where: { id }, data: { isActive: false, endedAt: effective } }); return tx.salaScheduleSlot.create({ data: { weekday: input.weekday, startTime: start, startsAt: effective, durationMinutes: input.durationMinutes ?? old.durationMinutes, specificCapacity: input.specificCapacity ?? null }, include: { exceptions: true } }); }); }
  async createSlot(input: ScheduleSlotDto) { const start = this.time(input.startTime); const duration = input.durationMinutes ?? 60; this.validateWindow(start, duration); const endMinutes = this.minutes(start) + duration; if (endMinutes > 24 * 60) throw new BadRequestException({ code: 'SALA_SCHEDULE_END_INVALID', message: 'Schedule must end before midnight' }); const existing = await this.prisma.salaScheduleSlot.findMany({ where: { weekday: input.weekday, isActive: true } }); if (existing.some((slot) => this.overlaps(this.minutes(slot.startTime), slot.durationMinutes, this.minutes(start), duration))) throw new ConflictException({ code: 'SALA_SCHEDULE_OVERLAP', message: 'Schedule windows cannot overlap' }); try { return await this.prisma.salaScheduleSlot.create({ data: { weekday: input.weekday, startTime: start, durationMinutes: duration, specificCapacity: input.specificCapacity ?? null } }); } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException({ code: 'SALA_SCHEDULE_DUPLICATE', message: 'Schedule window already exists' }); throw error; } }
  async addException(slotId: string, input: ScheduleExceptionDto) { if (input.type === SalaScheduleExceptionType.CLOSURE && input.capacityOverride != null) throw new BadRequestException({ code: 'SALA_EXCEPTION_CAPACITY_INVALID', message: 'Closure cannot define capacity override' }); if (input.type === SalaScheduleExceptionType.CAPACITY_OVERRIDE && input.capacityOverride == null) throw new BadRequestException({ code: 'SALA_EXCEPTION_CAPACITY_REQUIRED', message: 'Capacity override is required' }); try { const capacityOverride = input.type === SalaScheduleExceptionType.CAPACITY_OVERRIDE ? (input.capacityOverride ?? null) : null; return await this.prisma.salaScheduleException.create({ data: { scheduleSlotId: slotId, date: this.date(input.date), type: input.type, capacityOverride } }); } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException({ code: 'SALA_EXCEPTION_DUPLICATE', message: 'Exception already exists for this date' }); if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') throw new NotFoundException({ code: 'SALA_SCHEDULE_NOT_FOUND', message: 'Schedule slot not found' }); throw error; } }
  async listProfessors() {
    return this.prisma.internalUser.findMany({
      where: eligibleProfessorWhere,
      select: { id: true, firstName: true, lastName: true },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    });
  }

  async enrollOnlineStudent(input: OnlineStudentEnrollmentDto, actor: InternalActor) {
    if (!actor.roles.includes(Role.GENERAL_ADMIN) && !actor.roles.includes(Role.PROFESSOR)) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'No podés registrar alumnos online.' });
    }
    if ((input.person != null) === (input.dni != null)) {
      throw new BadRequestException({ code: 'ONLINE_STUDENT_PERSON_REQUIRED', message: 'Ingresá los datos de una Persona nueva o el DNI de una existente.' });
    }
    const professorId = actor.roles.includes(Role.GENERAL_ADMIN) ? input.professorId : actor.id;
    if (!professorId) {
      throw new BadRequestException({ code: 'SALA_PROFESSOR_INVALID', message: 'Seleccioná un profesor responsable.' });
    }
    if (input.professorId && input.professorId !== professorId) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Solo podés registrar alumnos online a tu nombre.' });
    }
    return this.prisma.$transaction(async tx => {
      if (!await tx.internalUser.findFirst({ where: { id: professorId, ...eligibleProfessorWhere }, select: { id: true } })) {
        throw new BadRequestException({ code: 'SALA_PROFESSOR_INVALID', message: 'El profesor seleccionado no está habilitado.' });
      }
      const created = input.person ? await this.people.createWithinTransaction(input.person, tx) : null;
      const personId = created?.personId ?? await this.people.getIdByDniWithinTransaction(input.dni!, tx);
      await this.lockPaymentPerson(tx, personId);
      await tx.$queryRaw`SELECT id FROM people WHERE id = ${personId}::uuid FOR UPDATE`;
      if (await tx.onlineStudent.findFirst({ where: { personId, endDate: null }, select: { id: true } })) {
        throw new ConflictException({ code: 'ONLINE_STUDENT_ALREADY_ENROLLED', message: 'Esta Persona ya tiene un seguimiento online vigente.' });
      }
      // Existing restrictions on exclusively online identities still apply to historic enrollments.
      await this.people.assertVisible(personId, actor, tx);
      await tx.onlineStudent.create({ data: { personId, professorId, startDate: this.date(this.todayOperational()) } });
      const initialPin = created?.initialPin ?? await this.people.ensurePortalCredentialWithinTransaction(personId, tx);
      return { personId, ...(initialPin !== undefined ? { initialPin } : {}) };
    });
  }

  async changeStudentModality(personId: string, input: ChangeStudentModalityDto, actor: InternalActor) {
    const conflict = (message: string) => new ConflictException({ code: 'SALA_MODALITY_CONFLICT', message });
    const forbidden = () => new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'No podés cambiar la modalidad de este alumno.' });
    const toOnline = input.modality === 'ONLINE';
    const sourceId = input.sourceId.toLowerCase();
    if (toOnline && (input.planId || input.mainProfessorId)) {
      throw new BadRequestException({ code: 'SALA_MODALITY_INPUT_INVALID', message: 'La modalidad online conserva el profesor y no utiliza un Plan presencial.' });
    }

    return this.prisma.$transaction(async tx => {
      await this.lockPaymentPerson(tx, personId);
      // Serialize with routine and training edits, while allowing booking foreign keys.
      await tx.$queryRaw`SELECT id FROM people WHERE id = ${personId}::uuid FOR NO KEY UPDATE`;
      await this.people.assertVisible(personId, actor, tx);

      const activeParticipation = { personId, endDate: null };
      const reference = await tx.salaParticipation.findFirst({ where: activeParticipation, select: { id: true } });
      if (reference) await this.lockParticipations(tx, [reference.id]);
      const [participation, online] = await Promise.all([
        tx.salaParticipation.findFirst({ where: activeParticipation, include: { plan: { select: { isOnline: true } } } }),
        tx.onlineStudent.findFirst({ where: { personId, endDate: null } }),
      ]);
      const now = new Date();
      const today = this.todayOperational(now);
      const date = this.date(today);
      const isGeneralAdmin = actor.roles.includes(Role.GENERAL_ADMIN);
      const canManageParticipation = isGeneralAdmin || actor.roles.includes(Role.ADMINISTRATIVE)
        || (actor.roles.includes(Role.PROFESSOR) && participation?.mainProfessorId === actor.id);
      if (participation?.id === sourceId && !canManageParticipation) throw forbidden();
      if (online?.id === sourceId && !await tx.onlineStudent.findFirst({
        where: { id: online.id, ...visibleOnlineStudents(actor, true) }, select: { id: true },
      })) throw personNotFound();
      if (participation && online || participation?.plan.isOnline
        || participation && participation.startDate > date || online && online.startDate > date) {
        throw conflict('Las vinculaciones vigentes requieren revisión administrativa antes de cambiar la modalidad.');
      }

      const source = participation ?? online;
      if (!source || source.id !== sourceId) {
        throw conflict('La vinculación cambió. Actualizá la ficha antes de volver a intentarlo.');
      }
      if (toOnline === Boolean(online)) return { modality: input.modality, sourceId: source.id };

      const routines = await tx.routine.findMany({ where: { personId, onlineStudentId: toOnline ? null : online!.id } });
      const moving = toOnline ? routines.filter(routine => routine.salaParticipationId === source.id) : routines;
      const inPersonHistory = toOnline ? routines.filter(routine => routine.salaParticipationId !== source.id)
        : await tx.routine.findMany({ where: { personId, onlineStudentId: null } });
      const firstMoving = moving.reduce((first, routine) => Math.min(first, routine.effectiveFrom.getTime()), Infinity);
      const currentMoving = routineForDate(moving, today);
      const combined = toOnline ? routines : [...inPersonHistory, ...moving];
      // In-person versions share a timeline; moving one owner must preserve periods of other links.
      const historicalEnds = new Map(routinePeriods(inPersonHistory).map(period => [period.routine.id, period.until]));
      const changesHistoricalPeriods = routinePeriods(combined).some(period =>
        historicalEnds.has(period.routine.id) && historicalEnds.get(period.routine.id) !== period.until);
      if (inPersonHistory.some(routine => routine.effectiveFrom >= date || routine.effectiveFrom.getTime() >= firstMoving)
        || changesHistoricalPeriods || routineForDate(combined, today)?.id !== currentMoving?.id
        || (!toOnline && inPersonHistory.some(routine => routine.status === RoutineStatus.ACTIVE))) {
        throw conflict('Los períodos de las rutinas se superponen o tienen una vinculación incompatible. Se requiere revisión administrativa.');
      }

      await this.assertNoModalityBookings(tx, personId, date, now);
      const ids = moving.map(routine => routine.id);
      if (toOnline && participation) {
        await this.assertNoModalityDebt(tx, personId, date);
        const professorId = participation.mainProfessorId;
        if (!await tx.internalUser.findFirst({ where: { id: professorId, ...eligibleProfessorWhere }, select: { id: true } })) {
          throw conflict('El profesor principal ya no está habilitado. Actualizá la asignación antes de cambiar la modalidad.');
        }
        const destination = await tx.onlineStudent.create({ data: { personId, professorId, startDate: date } });
        await tx.salaParticipation.update({ where: { id: participation.id }, data: { endDate: date } });
        await tx.routine.updateMany({ where: { id: { in: ids } }, data: { salaParticipationId: null, onlineStudentId: destination.id } });
        return { modality: input.modality, sourceId: destination.id };
      }

      if (!online || !input.planId) {
        throw new BadRequestException({ code: 'SALA_MODALITY_PLAN_REQUIRED', message: 'Seleccioná un Plan presencial para continuar.' });
      }
      const mainProfessorId = input.mainProfessorId?.toLowerCase() ?? online.professorId;
      if (mainProfessorId !== online.professorId && !isGeneralAdmin) throw forbidden();
      const destination = await this.joinWithinTransaction(tx, { personId, planId: input.planId, mainProfessorId, startDate: today });
      await tx.onlineStudent.update({ where: { id: online.id }, data: { endDate: date } });
      await tx.routine.updateMany({ where: { id: { in: ids } }, data: { salaParticipationId: destination.id, onlineStudentId: null } });
      return { modality: input.modality, sourceId: destination.id };
    });
  }

  private async assertNoModalityBookings(tx: Prisma.TransactionClient, personId: string, today: Date, now: Date) {
    const [fixed, reservations, occurrences] = await Promise.all([
      tx.fixedSalaBooking.findFirst({ where: { personId, OR: [{ endDate: null }, { endDate: { gte: today } }] }, select: { id: true } }),
      tx.oneOffReservation.findMany({ where: { personId, date: { gte: today }, cancelledAt: null },
        select: { date: true, startTime: true, scheduleSlot: { select: { startTime: true } }, occurrences: { select: { status: true } } } }),
      tx.salaOccurrence.findMany({ where: { personId, date: { gte: today }, status: { not: SalaOccurrenceStatus.CANCELLED } },
        select: { date: true, startTime: true, scheduleSlot: { select: { startTime: true } } } }),
    ]);
    const isFuture = (item: { date: Date; startTime: Date | null; scheduleSlot: { startTime: Date } }) =>
      this.operationalStart(item.date.toISOString().slice(0, 10), item.startTime ?? item.scheduleSlot.startTime) > now;
    if (fixed || reservations.some(item => !item.occurrences.some(occurrence => occurrence.status === SalaOccurrenceStatus.CANCELLED) && isFuture(item)) || occurrences.some(isFuture)) {
      throw new ConflictException({ code: 'SALA_MODALITY_BOOKINGS_PENDING', message: 'Hay turnos fijos, reservas o asistencias futuras. Se requiere resolución administrativa.' });
    }
  }

  private async assertNoModalityDebt(tx: Prisma.TransactionClient, personId: string, today: Date) {
    // Charge adjustments lock these rows independently of the person's payment lock.
    await tx.$queryRaw`SELECT id FROM sala_charges WHERE person_id = ${personId}::uuid ORDER BY id FOR UPDATE`;
    const [charges, paidCoverage] = await Promise.all([
      tx.salaCharge.findMany({ where: { personId }, include: { adjustments: true, allocations: { where: { payment: { reversal: null } } } } }),
      tx.salaPayment.findFirst({ where: { personId, reversal: null, coverageEndDate: { gt: today } }, select: { id: true } }),
    ]);
    const hasOutstanding = charges.some(charge => {
      const adjusted = charge.adjustments.reduce((total, adjustment) => total.plus(adjustment.amount), charge.amount);
      return charge.allocations.reduce((total, allocation) => total.minus(allocation.amount), adjusted).greaterThan(0);
    });
    if (hasOutstanding || paidCoverage) {
      throw new ConflictException({ code: 'SALA_MODALITY_FINANCIAL_PENDING', message: 'Hay saldos pendientes o cobertura presencial pagada para fechas futuras. Se requiere resolución administrativa.' });
    }
  }

  async getOnlineStudent(personId: string, actor: InternalActor) {
    await this.people.assertVisible(personId, actor);
    return this.prisma.onlineStudent.findFirst({
      where: { personId, endDate: null, ...visibleOnlineStudents(actor) },
      select: { id: true, professor: { select: paymentActorSelect } },
    });
  }

  assertPersonVisible(personId: string, actor: InternalActor) {
    return this.people.assertVisible(personId, actor);
  }

  async createStudent(input: CreateSalaStudentDto, actorId?: string) {
    const { personId, initialPin } = await this.prisma.$transaction(async (tx) => {
      const created = await this.people.createWithinTransaction(input, tx);
      await this.joinWithinTransaction(tx, { personId: created.personId, mainProfessorId: input.mainProfessorId, planId: input.planId, startDate: this.todayOperational(), paperHealthDeclarationSignedOn: input.paperHealthDeclarationSignedOn }, actorId);
      return created;
    });
    return { ...(await this.people.get(personId)), initialPin };
  }

  async join(input: { personId: string; mainProfessorId: string; planId: string; startDate: string; paperHealthDeclarationSignedOn?: string | undefined }, actorId?: string, actor?: InternalActor) {
    return this.prisma.$transaction((tx) => this.joinWithinTransaction(tx, input, actorId, actor));
  }

  private async joinWithinTransaction(tx: Prisma.TransactionClient, input: { personId: string; mainProfessorId: string; planId: string; startDate: string; paperHealthDeclarationSignedOn?: string | undefined }, actorId?: string, actor?: InternalActor) {
    await this.lockPaymentPerson(tx, input.personId);
    if (actor) await this.people.assertVisible(input.personId, actor, tx);
    const [person, professor, plan] = await Promise.all([tx.person.findUnique({ where: { id: input.personId }, select: { id: true } }), tx.internalUser.findFirst({ where: { id: input.mainProfessorId, ...eligibleProfessorWhere }, select: { id: true } }), this.selectPlanForAssignment(tx, input.planId)]);
    if (!person) throw new NotFoundException({ code: 'PERSON_NOT_FOUND', message: 'Person not found' });
    if (!professor) throw new BadRequestException({ code: 'SALA_PROFESSOR_INVALID', message: 'Professor is not eligible' });
    if (plan?.isOnline) throw this.legacyOnlinePlan();
    if (!plan || !plan.isSelectable) throw new BadRequestException({ code: 'SALA_PLAN_INVALID', message: 'Plan is not selectable' });
    try {
      const startDate = this.date(input.startDate);
      const participation = await tx.salaParticipation.create({ data: { personId: input.personId, mainProfessorId: input.mainProfessorId, planId: input.planId, startDate, planAssignments: { create: { planId: input.planId, effectiveFrom: startDate } } }, include: { plan: true, mainProfessor: true } });
      if (input.paperHealthDeclarationSignedOn !== undefined) {
        if (!actorId) throw new Error('Authenticated actor missing');
        await this.health.registerPaperWithinTransaction(tx, input.personId, input.paperHealthDeclarationSignedOn, actorId);
      }
      return participation;
    } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException({ code: 'SALA_ACTIVE_PARTICIPATION_EXISTS', message: 'Person already has an active Sala participation' }); throw error; }
  }
  async listParticipations(personId: string, actor?: InternalActor) {
    if (actor) await this.people.assertVisible(personId, actor);
    return this.prisma.salaParticipation.findMany({ where: { personId, ...(actor ? {
      OR: [{ plan: { isOnline: false } }, { id: { in: (await this.prisma.onlineStudent.findMany({ where: { personId, ...visibleOnlineStudents(actor) }, select: { id: true } })).map(link => link.id) } }],
    } : {}) }, orderBy: { startDate: 'desc' }, include: { plan: true, mainProfessor: true } }); }
  async leave(id: string, failureAfterMutations = false, actorId?: string) {
    const now = new Date();
    return this.prisma.$transaction((tx) => this.leaveInTransaction(tx, id, failureAfterMutations, actorId, now));
  }
  private async leaveInTransaction(tx: Prisma.TransactionClient, id: string, failureAfterMutations: boolean, actorId: string | undefined, now: Date) {
    await this.lockParticipations(tx, [id]);
    const current = await tx.salaParticipation.findFirst({ where: { id, endDate: null } });
    if (!current) throw new NotFoundException({ code: 'SALA_ACTIVE_PARTICIPATION_NOT_FOUND', message: 'Active participation not found' });
    const today = this.date(this.todayOperational(now));
    const fixed = await tx.fixedSalaBooking.findMany({ where: { salaParticipationId: id, startDate: { lte: today }, scheduleSlot: { weekday: this.weekday(today) }, OR: [{ endDate: null }, { endDate: { gte: today } }] }, include: { scheduleSlot: true } });
    for (const booking of fixed) {
      const startTime = booking.startTime ?? booking.scheduleSlot.startTime;
      if (this.operationalStart(today.toISOString().slice(0, 10), startTime) <= now) continue;
      await tx.salaOccurrence.upsert({
        where: { fixedSalaBookingId_date: { fixedSalaBookingId: booking.id, date: today } },
        create: { personId: current.personId, scheduleSlotId: booking.scheduleSlotId, date: today, startTime, serviceTypeId: booking.serviceTypeId, serviceDurationMinutes: booking.serviceDurationMinutes, fixedSalaBookingId: booking.id, origin: SalaOccurrenceOrigin.FIXED, status: SalaOccurrenceStatus.CANCELLED, createdBy: actorId ?? null, lastModifiedBy: actorId ?? null },
        update: {},
      });
    }
    await tx.fixedSalaBooking.updateMany({ where: { salaParticipationId: id, OR: [{ endDate: null }, { endDate: { gt: today } }] }, data: { endDate: today } });
    const reservations = await tx.oneOffReservation.findMany({ where: { salaParticipationId: id, date: { gte: today }, cancelledAt: null }, include: { scheduleSlot: true } });
    const futureReservations = reservations.filter(item => this.operationalStart(item.date.toISOString().slice(0, 10), item.startTime ?? item.scheduleSlot.startTime) > now);
    await tx.oneOffReservation.updateMany({ where: { id: { in: futureReservations.map(item => item.id) }, cancelledAt: null }, data: { cancelledAt: now } });
    const occurrences = await tx.salaOccurrence.findMany({ where: { personId: current.personId, date: { gte: today }, status: { not: SalaOccurrenceStatus.CANCELLED } }, include: { scheduleSlot: true } });
    const futureOccurrences = occurrences.filter(item => this.operationalStart(item.date.toISOString().slice(0, 10), item.startTime ?? item.scheduleSlot.startTime) > now);
    await tx.salaOccurrence.updateMany({ where: { id: { in: futureOccurrences.map(item => item.id) } }, data: { status: SalaOccurrenceStatus.CANCELLED, ...(actorId ? { lastModifiedBy: actorId } : {}) } });
    await tx.routine.updateMany({ where: { salaParticipationId: id, status: RoutineStatus.ACTIVE }, data: { status: RoutineStatus.HISTORICAL } });
    await tx.salaClinicalIndication.updateMany({ where: { personId: current.personId, status: 'ACTIVE' }, data: { status: 'CLOSED', closedAt: now, ...(actorId ? { closedById: actorId } : {}) } });
    if (failureAfterMutations) throw new Error('SIMULATED_LEAVE_FAILURE');
    return tx.salaParticipation.update({ where: { id }, data: { endDate: today }, include: { plan: true, mainProfessor: true } });
  }

  private async lockParticipations(tx: Prisma.TransactionClient, ids: string[]) {
    if (!ids.length) throw new BadRequestException({ code: 'SALA_PARTICIPATION_IDS_REQUIRED', message: 'Seleccioná al menos una participación.' });
    await tx.$queryRaw`SELECT id FROM sala_participations WHERE id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;
  }
  private async assertActiveParticipations(tx: Prisma.TransactionClient, ids: string[]) {
    const count = await tx.salaParticipation.count({ where: { id: { in: ids }, endDate: null } });
    if (count !== ids.length) throw new NotFoundException({ code: 'SALA_ACTIVE_PARTICIPATION_NOT_FOUND', message: 'Active participation not found' });
  }
  async updateObjective(participationId: string, objective: string | null | undefined, actorId: string) {
    const actor = await this.prisma.internalUser.findUnique({ where: { id: actorId }, select: { roles: true } });
    if (!actor?.roles.some(({ role }) => role === Role.PROFESSOR || role === Role.GENERAL_ADMIN)) {
      throw new ForbiddenException({ code: 'SALA_OBJECTIVE_FORBIDDEN', message: 'No tenés permiso para modificar el Objetivo.' });
    }
    return this.prisma.$transaction(async (tx) => {
      await this.lockParticipations(tx, [participationId]);
      await this.assertActiveParticipations(tx, [participationId]);
      return tx.salaParticipation.update({ where: { id: participationId }, data: { objective: objective?.trim() || null }, select: { objective: true } });
    });
  }
  async leaveImpact(participationId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockParticipations(tx, [participationId]);
      await this.assertActiveParticipations(tx, [participationId]);
      const current = await tx.salaParticipation.findUniqueOrThrow({ where: { id: participationId }, select: { personId: true } });
      const now = new Date();
      const today = this.date(this.todayOperational(now));
      const [fixedBookings, reservations, activeRoutines, activeClinicalIndications] = await Promise.all([
        tx.fixedSalaBooking.count({ where: { salaParticipationId: participationId, OR: [{ endDate: null }, { endDate: { gt: today } }] } }),
        tx.oneOffReservation.findMany({ where: { salaParticipationId: participationId, date: { gte: today }, cancelledAt: null }, include: { scheduleSlot: true } }),
        this.currentAndScheduledRoutineIds(tx, { salaParticipationId: participationId }).then(ids => ids.length),
        tx.salaClinicalIndication.count({ where: { personId: current.personId, status: 'ACTIVE' } }),
      ]);
      const futureReservations = reservations.filter(item => this.operationalStart(item.date.toISOString().slice(0, 10), item.startTime ?? item.scheduleSlot.startTime) > now).length;
      return { fixedBookings, futureReservations, activeRoutines, activeClinicalIndications };
    });
  }
  async bulkChangeProfessor(participationIds: string[], mainProfessorId: string) {
    const ids = [...new Set(participationIds.map((id) => id.toLowerCase()))];
    return this.prisma.$transaction(async (tx) => {
      const professor = await tx.internalUser.findFirst({ where: { id: mainProfessorId, ...eligibleProfessorWhere }, select: { id: true } });
      if (!professor) throw new BadRequestException({ code: 'SALA_PROFESSOR_INVALID', message: 'Professor is not eligible' });
      await this.lockParticipations(tx, ids);
      await this.assertActiveParticipations(tx, ids);
      const result = await tx.salaParticipation.updateMany({ where: { id: { in: ids }, endDate: null }, data: { mainProfessorId } });
      return { affected: result.count };
    });
  }
  async bulkLeave(participationIds: string[], actorId: string) {
    const now = new Date();
    const ids = [...new Set(participationIds.map((id) => id.toLowerCase()))].sort();
    return this.prisma.$transaction(async (tx) => {
      await this.lockParticipations(tx, ids);
      await this.assertActiveParticipations(tx, ids);
      for (const id of ids) await this.leaveInTransaction(tx, id, false, actorId, now);
      return { affected: ids.length };
    });
  }
  async changeProfessor(id: string, mainProfessorId: string) {
    const professor = await this.prisma.internalUser.findUnique({ where: { id: mainProfessorId }, include: { roles: true } }); if (!professor || professor.status !== InternalUserStatus.ACTIVE || !professor.roles.some((role) => role.role === Role.PROFESSOR)) throw new BadRequestException({ code: 'SALA_PROFESSOR_INVALID', message: 'Professor is not eligible' });
    try {
      return await this.prisma.salaParticipation.update({ where: { id, plan: { isOnline: false } }, data: { mainProfessorId }, include: { plan: true, mainProfessor: true } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new NotFoundException({ code: 'SALA_ACTIVE_PARTICIPATION_NOT_FOUND', message: 'Active participation not found' });
      }
      throw error;
    }
  }
  async changePlan(id: string, planId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockParticipations(tx, [id]);
      const participation = await tx.salaParticipation.findUnique({ where: { id }, select: { plan: { select: { isOnline: true } } } });
      if (!participation || participation.plan.isOnline) throw new NotFoundException({ code: 'SALA_ACTIVE_PARTICIPATION_NOT_FOUND', message: 'Active participation not found' });
      const plan = await this.selectPlanForAssignment(tx, planId);
      if (!plan?.isSelectable) throw new BadRequestException({ code: 'SALA_PLAN_INVALID', message: 'Plan is not selectable' });
      if (plan.isOnline) throw new ConflictException({ code: 'SALA_PLAN_MODALITY_CHANGE', message: 'El nuevo Plan debe tener la misma modalidad que la participación.' });
      return this.updateParticipationPlanWithinTransaction(tx, id, planId);
    });
  }
  private async updateParticipationPlanWithinTransaction(tx: Prisma.TransactionClient, id: string, planId: string) {
    const today = this.date(this.todayOperational());
    const effectiveFrom = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1));
    try { return await tx.salaParticipation.update({ where: { id }, data: { planId, planAssignments: { upsert: { where: { salaParticipationId_effectiveFrom: { salaParticipationId: id, effectiveFrom } }, create: { planId, effectiveFrom }, update: { planId } } } }, include: { plan: true, mainProfessor: true } }); } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw new NotFoundException({ code: 'SALA_ACTIVE_PARTICIPATION_NOT_FOUND', message: 'Active participation not found' }); throw error; }
  }
  async hasActiveSalaParticipation(personId: string) { return (await this.prisma.salaParticipation.count({ where: { personId, endDate: null } })) > 0; }
  operationalStart(date: string, time: Date): Date {
    const [year, month, day] = date.split('-').map(Number);
    const utc = Date.UTC(year!, month! - 1, day!, time.getUTCHours(), time.getUTCMinutes());
    const zone = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Argentina/Buenos_Aires', timeZoneName: 'shortOffset' })
      .formatToParts(new Date(utc)).find((part) => part.type === 'timeZoneName')?.value ?? 'GMT-3';
    const match = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(zone);
    const offset = match ? (match[1] === '+' ? 1 : -1) * (Number(match[2]) * 60 + Number(match[3] ?? 0)) : -180;
    return new Date(utc - offset * 60_000);
  }

  async cancelFixedOccurrenceFromPortal(fixedBookingId: string, personId: string, date: string, now: Date) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM fixed_sala_bookings WHERE id = ${fixedBookingId}::uuid FOR UPDATE`;
      const booking = await tx.fixedSalaBooking.findUnique({ where: { id: fixedBookingId }, include: { scheduleSlot: true } });
      if (!booking || booking.personId !== personId) throw new ForbiddenException({ code: 'PORTAL_RESOURCE_FORBIDDEN', message: 'No podés cancelar este turno.' });
      const day = this.date(date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date || day < booking.startDate || (booking.endDate && day > booking.endDate) || this.weekday(day) !== booking.scheduleSlot.weekday) {
        throw new BadRequestException({ code: 'PORTAL_FIXED_OCCURRENCE_INVALID', message: 'La fecha no corresponde a este turno fijo.' });
      }
      const startTime = booking.startTime ?? booking.scheduleSlot.startTime;
      if (this.operationalStart(date, startTime) <= now) throw new ConflictException({ code: 'PORTAL_FIXED_OCCURRENCE_STARTED', message: 'El turno ya comenzó y no se puede cancelar desde Portal.' });
      const existing = await tx.salaOccurrence.findUnique({ where: { fixedSalaBookingId_date: { fixedSalaBookingId: fixedBookingId, date: day } } });
      if (existing?.status === SalaOccurrenceStatus.CANCELLED) return existing;
      if (existing && existing.status !== SalaOccurrenceStatus.RESERVED) throw new ConflictException({ code: 'PORTAL_FIXED_OCCURRENCE_NOT_CANCELLABLE', message: 'El estado del turno no permite cancelarlo desde Portal.' });
      if (existing) return tx.salaOccurrence.update({ where: { id: existing.id }, data: { status: SalaOccurrenceStatus.CANCELLED, lastModifiedBy: null, cancelledForNonPaymentAt: null } });
      return tx.salaOccurrence.create({ data: { personId, scheduleSlotId: booking.scheduleSlotId, date: day, startTime, serviceTypeId: booking.serviceTypeId, serviceDurationMinutes: booking.serviceDurationMinutes, origin: SalaOccurrenceOrigin.FIXED, status: SalaOccurrenceStatus.CANCELLED, fixedSalaBookingId: fixedBookingId, createdBy: null, lastModifiedBy: null, cancelledForNonPaymentAt: null } });
    });
  }

  private async reconcileUnpaidFixed(date: string, client: Prisma.TransactionClient | PrismaService): Promise<void> {
    if (date > this.todayOperational()) return;
    const day = this.date(date);
    const fixed = await client.fixedSalaBooking.findMany({
      where: { startDate: { lte: day }, scheduleSlot: { weekday: this.weekday(day) }, OR: [{ endDate: null }, { endDate: { gte: day } }] },
      include: { scheduleSlot: { select: { startTime: true } } },
    });
    if (!fixed.length) return;
    const [payments, occurrences] = await Promise.all([
      client.salaPayment.findMany({ where: { personId: { in: [...new Set(fixed.map((item) => item.personId))] }, coverageStartDate: { lte: day }, coverageEndDate: { gte: day } }, include: { reversal: true } }),
      client.salaOccurrence.findMany({ where: { date: day, fixedSalaBookingId: { in: fixed.map((item) => item.id) } } }),
    ]);
    const existing = new Map(occurrences.map((item) => [item.fixedSalaBookingId, item]));
    const now = new Date();
    for (const booking of fixed) {
      const startsAt = this.operationalStart(date, booking.startTime ?? booking.scheduleSlot.startTime);
      if (startsAt > now || booking.createdAt > startsAt || payments.some((payment) => payment.personId === booking.personId && this.paymentCoversDate(payment, day, startsAt))) continue;
      const occurrence = existing.get(booking.id);
      if (occurrence) {
        if (occurrence.status === SalaOccurrenceStatus.RESERVED && !occurrence.cancelledForNonPaymentAt) {
          await client.salaOccurrence.updateMany({ where: { id: occurrence.id, status: SalaOccurrenceStatus.RESERVED, cancelledForNonPaymentAt: null }, data: { status: SalaOccurrenceStatus.CANCELLED, cancelledForNonPaymentAt: now } });
        }
      } else {
        await client.salaOccurrence.createMany({ data: [{ personId: booking.personId, scheduleSlotId: booking.scheduleSlotId, date: day, startTime: booking.startTime ?? booking.scheduleSlot.startTime, serviceTypeId: booking.serviceTypeId, serviceDurationMinutes: booking.serviceDurationMinutes, origin: SalaOccurrenceOrigin.FIXED, status: SalaOccurrenceStatus.CANCELLED, fixedSalaBookingId: booking.id, cancelledForNonPaymentAt: now }], skipDuplicates: true });
      }
    }
  }

  async fixedOccurrenceStates(personId: string, dates: string[]) {
    const uniqueDates = [...new Set(dates)];
    const bookings = await this.prisma.fixedSalaBooking.findMany({ where: { personId }, include: { scheduleSlot: true } });
    const relevantDates = uniqueDates.filter((date) => bookings.some((booking) => booking.scheduleSlot.weekday === this.weekday(this.date(date)) && booking.startDate <= this.date(date) && (!booking.endDate || booking.endDate >= this.date(date))));
    for (const date of relevantDates) await this.reconcileUnpaidFixed(date, this.prisma);
    const days = relevantDates.map((date) => this.date(date));
    const [occurrences, payments] = await Promise.all([
      this.prisma.salaOccurrence.findMany({ where: { personId, date: { in: days }, fixedSalaBookingId: { not: null } } }),
      this.prisma.salaPayment.findMany({ where: { personId, OR: days.map(day => ({ coverageStartDate: { lte: day }, coverageEndDate: { gte: day } })) }, include: { reversal: true } }),
    ]);
    return relevantDates.flatMap((date) => bookings.filter((booking) => booking.scheduleSlot.weekday === this.weekday(this.date(date)) && booking.startDate <= this.date(date) && (!booking.endDate || booking.endDate >= this.date(date))).map((booking) => {
      const occurrence = occurrences.find((item) => item.fixedSalaBookingId === booking.id && item.date.getTime() === this.date(date).getTime());
      const startsAt = this.operationalStart(date, booking.startTime ?? booking.scheduleSlot.startTime);
      const paid = payments.some((payment) => this.paymentCoversDate(payment, this.date(date), startsAt));
      const status = occurrence?.status ?? (!paid && (startsAt > new Date() || booking.createdAt <= startsAt) ? 'PENDING_PAYMENT' : 'RESERVED');
      return { fixedSalaBookingId: booking.id, date, startTime: this.formatMinutes(this.minutes(occurrence?.startTime ?? booking.startTime ?? booking.scheduleSlot.startTime)), status, cancelledForNonPayment: Boolean(occurrence?.cancelledForNonPaymentAt) };
    }));
  }

  async availability(date: string, client: Prisma.TransactionClient | PrismaService = this.prisma, excludeFixedBookingId?: string) {
    await this.reconcileUnpaidFixed(date, client);
    const day = this.date(date);
    const weekday = this.weekday(day);
    const [windows, config, fixed, oneOff, explicit] = await Promise.all([
      client.salaScheduleSlot.findMany({ where: { weekday, ...(date < this.todayOperational() ? {} : { isActive: true }), startsAt: { lte: day }, OR: [{ endedAt: null }, { endedAt: { gte: day } }] }, include: { exceptions: { where: { date: day } } }, orderBy: { startTime: 'asc' } }),
      client.salaConfiguration.findUnique({ where: { id: 'default' } }),
      client.fixedSalaBooking.findMany({ where: { startDate: { lte: day }, ...(excludeFixedBookingId ? { id: { not: excludeFixedBookingId } } : {}), OR: [{ endDate: null }, { endDate: { gte: day } }] }, include: { serviceType: true } }),
      client.oneOffReservation.findMany({ where: { date: day, cancelledAt: null }, include: { serviceType: true } }),
      client.salaOccurrence.findMany({ where: { date: day }, include: { serviceType: true } }),
    ]);
    const cancelledFixed = new Set(explicit.filter((item) => item.status === SalaOccurrenceStatus.CANCELLED).map((item) => item.fixedSalaBookingId));
    const cancelledOneOff = new Set(explicit.filter((item) => item.status === SalaOccurrenceStatus.CANCELLED).map((item) => item.oneOffReservationId));
    const result: Array<{ slotId: string; scheduleSlotId: string; startTime: string; endTime: string; date: string; capacity: number; reserved: number; available: number; isOverbooked: boolean; isClosed: boolean }> = [];
    for (const window of windows) {
      const exception = window.exceptions[0];
      const isClosed = exception?.type === SalaScheduleExceptionType.CLOSURE;
      const capacity = exception?.type === SalaScheduleExceptionType.CAPACITY_OVERRIDE ? (exception.capacityOverride ?? 1) : (window.specificCapacity ?? config?.generalCapacity ?? 10);
      const windowStart = this.minutes(window.startTime);
      for (let start = windowStart; start < windowStart + window.durationMinutes; start += 15) {
        const occupying = [
          ...fixed.filter((booking) => booking.scheduleSlotId === window.id && !cancelledFixed.has(booking.id)),
          ...oneOff.filter((booking) => booking.scheduleSlotId === window.id && !cancelledOneOff.has(booking.id)),
          ...explicit.filter((item) => item.scheduleSlotId === window.id && item.status === SalaOccurrenceStatus.ATTENDED && item.origin === SalaOccurrenceOrigin.SPONTANEOUS),
        ].filter((booking) => {
          const bookingStart = booking.startTime ? this.minutes(booking.startTime) : windowStart;
          const duration = booking.serviceDurationMinutes ?? booking.serviceType?.durationMinutes ?? SALA_DEFAULT_DURATION_MINUTES;
          return bookingStart < start + 15 && start < bookingStart + duration;
        });
        const reserved = new Set(occupying.map((booking) => booking.personId)).size;
        const startTime = this.formatMinutes(start);
        result.push({ slotId: `${window.id}:${startTime}`, scheduleSlotId: window.id, startTime, endTime: this.formatMinutes(start + 15), date, capacity, reserved, available: Math.max(capacity - reserved, 0), isOverbooked: reserved > capacity, isClosed });
      }
    }
    return result;
  }
  async createFixed(input: FixedBookingDto) { if (input.endDate && input.endDate < input.startDate) throw new BadRequestException({ code: 'SALA_BOOKING_DATE_INVALID', message: 'End date must be on or after start date' }); return this.prisma.$transaction(async (tx) => { const resolved = await this.validateBooking(tx, input, input.startDate); try { return await tx.fixedSalaBooking.create({ data: { personId: input.personId, salaParticipationId: input.salaParticipationId, scheduleSlotId: input.scheduleSlotId, serviceTypeId: input.serviceTypeId ?? null, serviceDurationMinutes: resolved.durationMinutes, startTime: resolved.startTime, startDate: this.date(input.startDate), endDate: input.endDate ? this.date(input.endDate) : null }, include: { scheduleSlot: true, serviceType: true } }); } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException({ code: 'SALA_FIXED_BOOKING_DUPLICATE', message: 'Equivalent fixed booking already exists' }); throw error; } }); }
  async createReservation(input: OneOffReservationDto, beforeCreate?: (resolved: { startTime: Date; durationMinutes: number }) => void, options: { requirePortalReplacement?: boolean } = {}) {
    return this.prisma.$transaction(tx => this.createReservationWithinTransaction(tx, input, beforeCreate, options));
  }
  private async createReservationWithinTransaction(tx: Prisma.TransactionClient, input: OneOffReservationDto, beforeCreate?: (resolved: { startTime: Date; durationMinutes: number }) => void, options: { requirePortalReplacement?: boolean } = {}) {
    const resolved = await this.validateBooking(tx, input, input.date, undefined, options.requirePortalReplacement);
    beforeCreate?.(resolved);
    try {
      return await tx.oneOffReservation.create({
        data: { personId: input.personId, salaParticipationId: input.salaParticipationId, scheduleSlotId: input.scheduleSlotId, serviceTypeId: input.serviceTypeId ?? null, serviceDurationMinutes: resolved.durationMinutes, startTime: resolved.startTime, date: this.date(input.date) },
        include: { scheduleSlot: true, serviceType: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException({ code: 'SALA_RESERVATION_DUPLICATE', message: 'Reservation already exists' });
      throw error;
    }
  }

  async reassignFixedOccurrence(id: string, sourceDate: string, input: ReassignFixedOccurrenceDto, actorId: string) {
    return this.prisma.$transaction(async tx => {
      const initial = await tx.fixedSalaBooking.findUnique({ where: { id } });
      if (!initial) throw new NotFoundException({ code: 'SALA_FIXED_BOOKING_NOT_FOUND', message: 'No se encontró el turno fijo.' });
      await this.lockParticipations(tx, [initial.salaParticipationId]);
      await tx.$queryRaw`SELECT id FROM fixed_sala_bookings WHERE id = ${id}::uuid FOR UPDATE`;
      const booking = await tx.fixedSalaBooking.findUniqueOrThrow({ where: { id }, include: { scheduleSlot: true } });
      const day = this.date(sourceDate);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(sourceDate) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== sourceDate || day < booking.startDate || (booking.endDate && day > booking.endDate) || this.weekday(day) !== booking.scheduleSlot.weekday) {
        throw new BadRequestException({ code: 'SALA_FIXED_OCCURRENCE_INVALID', message: 'La fecha seleccionada no corresponde a este turno fijo.' });
      }
      const now = new Date();
      const startTime = booking.startTime ?? booking.scheduleSlot.startTime;
      if (this.operationalStart(sourceDate, startTime) <= now) throw new ConflictException({ code: 'SALA_FIXED_OCCURRENCE_STARTED', message: 'El turno ya comenzó y no se puede reprogramar.' });
      const target = this.date(input.targetDate);
      const week = this.replacementWeek(day);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.targetDate) || !Number.isFinite(target.getTime()) || target.toISOString().slice(0, 10) !== input.targetDate || input.targetDate === sourceDate || target < week.start || target > week.end) {
        throw new BadRequestException({ code: 'SALA_FIXED_OCCURRENCE_REASSIGN_WEEK_INVALID', message: 'El nuevo horario debe pertenecer a la misma semana que el turno original y a otro día.' });
      }
      if (this.operationalStart(input.targetDate, this.time(input.startTime)) <= now) throw new ConflictException({ code: 'SALA_FIXED_OCCURRENCE_STARTED', message: 'El nuevo horario ya comenzó y no se puede reservar.' });
      const existing = await tx.salaOccurrence.findUnique({ where: { fixedSalaBookingId_date: { fixedSalaBookingId: id, date: day } } });
      if (existing?.cancelledForNonPaymentAt) throw new ConflictException({ code: 'SALA_FIXED_OCCURRENCE_NON_PAYMENT_CANCELLED', message: 'Esta fecha fue cancelada por falta de pago y no puede reprogramarse.' });
      const portalCancellation = existing?.status === SalaOccurrenceStatus.CANCELLED && existing.origin === SalaOccurrenceOrigin.FIXED && existing.fixedSalaBookingId !== null && existing.lastModifiedBy === null;
      if (portalCancellation) {
        if (await this.portalReplacementAllowanceForWeek(tx, booking.personId, day) < 1) throw new ConflictException({ code: 'SALA_FIXED_OCCURRENCE_REPLACEMENT_ALREADY_USED', message: 'Esta fecha ya fue cancelada y su reemplazo ya fue utilizado.' });
        // Preserve the student's original cancellation; the new reservation consumes its weekly credit.
      } else {
        if (existing && existing.status !== SalaOccurrenceStatus.RESERVED) throw new ConflictException({ code: 'SALA_FIXED_OCCURRENCE_NOT_REASSIGNABLE', message: 'Esta fecha del turno fijo ya no puede reprogramarse.' });
        const cancellation = { status: SalaOccurrenceStatus.CANCELLED, lastModifiedBy: actorId, cancelledForNonPaymentAt: null };
        if (existing) await tx.salaOccurrence.update({ where: { id: existing.id }, data: cancellation });
        else await tx.salaOccurrence.create({ data: { ...cancellation, personId: booking.personId, scheduleSlotId: booking.scheduleSlotId, date: day, startTime, serviceTypeId: booking.serviceTypeId, serviceDurationMinutes: booking.serviceDurationMinutes, origin: SalaOccurrenceOrigin.FIXED, fixedSalaBookingId: id, createdBy: actorId } });
      }
      return this.createReservationWithinTransaction(tx, { personId: booking.personId, salaParticipationId: booking.salaParticipationId, scheduleSlotId: input.scheduleSlotId, date: input.targetDate, startTime: input.startTime });
    });
  }

  async listFixed(personId: string) { return this.prisma.fixedSalaBooking.findMany({ where: { personId }, include: { scheduleSlot: true, serviceType: true }, orderBy: { startDate: 'desc' } }); }
  async changeFixed(input: ChangeFixedBookingDto) { if (input.endDate && input.endDate < input.startDate) throw new BadRequestException({ code: 'SALA_BOOKING_DATE_INVALID', message: 'End date must be on or after start date' }); return this.prisma.$transaction(async (tx) => { const current = await tx.fixedSalaBooking.findUnique({ where: { id: input.id } }); if (!current) throw new NotFoundException({ code: 'SALA_FIXED_BOOKING_NOT_FOUND', message: 'Fixed booking not found' }); const resolved = await this.validateBooking(tx, input, input.startDate, current); const effective = this.date(input.startDate); if (current.startDate.getTime() === effective.getTime()) { return tx.fixedSalaBooking.update({ where: { id: input.id }, data: { scheduleSlotId: input.scheduleSlotId, serviceTypeId: input.serviceTypeId ?? null, serviceDurationMinutes: resolved.durationMinutes, startTime: resolved.startTime, ...(input.endDate !== undefined ? { endDate: input.endDate ? this.date(input.endDate) : null } : {}) }, include: { scheduleSlot: true, serviceType: true } }); } await tx.fixedSalaBooking.update({ where: { id: input.id }, data: { endDate: new Date(effective.getTime() - 86400000) } }); try { return await tx.fixedSalaBooking.create({ data: { personId: input.personId, salaParticipationId: input.salaParticipationId, scheduleSlotId: input.scheduleSlotId, serviceTypeId: input.serviceTypeId ?? null, serviceDurationMinutes: resolved.durationMinutes, startTime: resolved.startTime, startDate: effective, endDate: input.endDate ? this.date(input.endDate) : null }, include: { scheduleSlot: true, serviceType: true } }); } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException({ code: 'SALA_FIXED_BOOKING_DUPLICATE', message: 'Equivalent fixed booking already exists' }); throw error; } }); }
  async listReservations(personId: string) { return this.prisma.oneOffReservation.findMany({ where: { personId }, include: { scheduleSlot: true, serviceType: true }, orderBy: { date: 'desc' } }); }
  async endFixed(id: string, endDate: string) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM fixed_sala_bookings WHERE id = ${id}::uuid FOR UPDATE`;
      const booking = await tx.fixedSalaBooking.findUnique({ where: { id } });
      if (!booking) throw new NotFoundException({ code: 'SALA_FIXED_BOOKING_NOT_FOUND', message: 'Fixed booking not found' });
      const effectiveEnd = this.date(endDate);
      if (effectiveEnd < booking.startDate) {
        await tx.salaOccurrence.deleteMany({ where: { fixedSalaBookingId: id, date: { gte: booking.startDate } } });
        return tx.fixedSalaBooking.delete({ where: { id } });
      }
      return tx.fixedSalaBooking.update({ where: { id }, data: { endDate: effectiveEnd } });
    });
  }
  async cancelReservation(id: string) { try { return await this.prisma.oneOffReservation.update({ where: { id }, data: { cancelledAt: new Date() } }); } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw new NotFoundException({ code: 'SALA_RESERVATION_NOT_FOUND', message: 'Reservation not found' }); throw error; } }
  async listMovementPatterns() { return this.prisma.exerciseMovementPattern.findMany({ orderBy: { name: 'asc' } }); }
  async saveMovementPattern(name: string, id?: string) {
    const trimmed = name.trim();
    if (!trimmed) throw new BadRequestException({ code: 'SALA_MOVEMENT_PATTERN_NAME_REQUIRED', message: 'El nombre del patrón es obligatorio.' });
    const data = { name: trimmed, normalizedName: this.normalizeName(name) };
    try {
      return id ? await this.prisma.exerciseMovementPattern.update({ where: { id }, data }) : await this.prisma.exerciseMovementPattern.create({ data });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') throw new ConflictException({ code: 'SALA_MOVEMENT_PATTERN_DUPLICATE', message: 'Ya existe un patrón con ese nombre.' });
        if (error.code === 'P2025') throw new NotFoundException({ code: 'SALA_MOVEMENT_PATTERN_NOT_FOUND', message: 'No existe el patrón.' });
      }
      throw error;
    }
  }
  private async validateMovementPattern(id?: string | null) {
    if (id && !await this.prisma.exerciseMovementPattern.findUnique({ where: { id } })) throw new BadRequestException({ code: 'SALA_MOVEMENT_PATTERN_NOT_FOUND', message: 'No existe el patrón seleccionado.' });
  }
  async listExerciseDefinitions(includeInactive = false) { return this.prisma.exerciseDefinition.findMany({ where: includeInactive ? {} : { isActive: true }, orderBy: { name: 'asc' } }); }
  async createExerciseDefinition(input: ExerciseDefinitionDto) {
    await this.validateMovementPattern(input.movementPatternId);
    const youtubeVideoUrl = this.normalizeExerciseVideo(input.youtubeVideoUrl);
    try {
      return await this.prisma.exerciseDefinition.create({ data: {
        ...(input.movementPatternId !== undefined ? { movementPatternId: input.movementPatternId } : {}),
        name: input.name.trim(),
        primaryMuscle: this.optionalText(input.primaryMuscle),
        description: this.optionalText(input.description),
        requiresWeight: input.requiresWeight ?? null,
        youtubeVideoUrl,
      } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException({ code: 'SALA_EXERCISE_DUPLICATE', message: 'Exercise already exists' });
      throw error;
    }
  }

  async updateExerciseDefinition(id: string, input: ExerciseDefinitionDto) {
    await this.validateMovementPattern(input.movementPatternId);
    const youtubeVideoUrl = input.youtubeVideoUrl === undefined ? undefined : this.normalizeExerciseVideo(input.youtubeVideoUrl);
    try {
      return await this.prisma.exerciseDefinition.update({ where: { id }, data: {
        ...(input.movementPatternId !== undefined ? { movementPatternId: input.movementPatternId } : {}),
        ...(input.requiresWeight !== undefined ? { requiresWeight: input.requiresWeight } : {}),
        ...(youtubeVideoUrl !== undefined ? { youtubeVideoUrl } : {}),
        name: input.name.trim(),
        primaryMuscle: this.optionalText(input.primaryMuscle),
        description: this.optionalText(input.description),
      } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw new NotFoundException({ code: 'SALA_EXERCISE_NOT_FOUND', message: 'Exercise not found' });
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException({ code: 'SALA_EXERCISE_DUPLICATE', message: 'Exercise already exists' });
      throw error;
    }
  }

  private normalizeExerciseVideo(input: ExerciseDefinitionDto['youtubeVideoUrl']): string | null {
    if (!input?.trim()) return null;
    const videoId = extractYouTubeVideoId(input);
    if (!videoId) throw new BadRequestException({ code: 'SALA_EXERCISE_VIDEO_INVALID', message: YOUTUBE_VIDEO_URL_ERROR });
    return `https://www.youtube.com/watch?v=${videoId}`;
  }

  async retireExerciseDefinition(id: string, confirmActiveRoutineImpact: boolean) {
    return this.prisma.$transaction(async (tx) => {
      const exercise = await tx.exerciseDefinition.findUnique({ where: { id } });
      if (!exercise || !exercise.isActive) throw new NotFoundException({ code: 'SALA_EXERCISE_NOT_FOUND', message: 'Exercise not found' });
      const templateReference = await tx.routineTemplateExercise.findFirst({ where: { exerciseDefinitionId: id }, select: { id: true } });
      if (templateReference) throw new ConflictException({ code: 'SALA_EXERCISE_IN_ROUTINE_TEMPLATE', message: 'No se puede retirar el ejercicio porque está incluido en una rutina preestablecida. Primero quitá el ejercicio de esa rutina para poder retirarlo.' });
      const protectedIds = await this.currentAndScheduledRoutineIds(tx, { salaParticipation: { endDate: null } });
      const affectedDays = await tx.routineDay.findMany({ where: { routineId: { in: protectedIds }, exercises: { some: { exerciseDefinitionId: id } } }, select: { routineId: true }, distinct: ['routineId'] });
      const activeRoutines = affectedDays.length;
      if (activeRoutines > 0 && !confirmActiveRoutineImpact) throw new ConflictException({ code: 'SALA_EXERCISE_RETIRE_CONFIRMATION_REQUIRED', message: 'Confirmation is required because active routines are affected', details: { activeRoutines } });
      if (activeRoutines > 0) await tx.routineExercise.deleteMany({ where: { exerciseDefinitionId: id, routineDay: { routineId: { in: protectedIds } } } });
      const retired = await tx.exerciseDefinition.update({ where: { id }, data: { isActive: false } });
      return { exercise: retired, affectedActiveRoutines: activeRoutines };
    });
  }
  async deleteMovementPattern(id: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.exerciseDefinition.updateMany({ where: { movementPatternId: id }, data: { movementPatternId: null } });
        return await tx.exerciseMovementPattern.delete({ where: { id } });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw new NotFoundException({ code: 'SALA_MOVEMENT_PATTERN_NOT_FOUND', message: 'Movement pattern not found' });
      throw error;
    }
  }
  async listRoutineTemplates() {
    return this.prisma.routineTemplate.findMany({ orderBy: { name: 'asc' }, include: this.routineTemplateInclude() });
  }
  async createRoutineTemplate(input: RoutineTemplateDto) {
    const name = this.validateRoutineTemplate(input);
    return this.prisma.$transaction(async (tx) => {
      await this.validateRoutineExercises(tx, input);
      return tx.routineTemplate.create({ data: { name, days: { create: this.routineContent(input.days) } }, include: this.routineTemplateInclude() });
    });
  }
  async updateRoutineTemplate(id: string, input: RoutineTemplateDto) {
    const name = this.validateRoutineTemplate(input);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.validateRoutineExercises(tx, input);
        await tx.routineTemplate.update({ where: { id }, data: { name } });
        await tx.routineTemplateDay.deleteMany({ where: { routineTemplateId: id } });
        return tx.routineTemplate.update({ where: { id }, data: { days: { create: this.routineContent(input.days) } }, include: this.routineTemplateInclude() });
      });
    } catch (error) { this.handleRoutineTemplateNotFound(error); throw error; }
  }
  async deleteRoutineTemplate(id: string) {
    try { return await this.prisma.routineTemplate.delete({ where: { id } }); }
    catch (error) { this.handleRoutineTemplateNotFound(error); throw error; }
  }
  private handleRoutineTemplateNotFound(error: unknown): void {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw new NotFoundException({ code: 'SALA_ROUTINE_TEMPLATE_NOT_FOUND', message: 'Routine template not found' });
  }
  private validateRoutineTemplate(input: RoutineTemplateDto): string {
    const name = input.name.trim();
    if (!name || name.length > 120) throw new BadRequestException({ code: 'SALA_ROUTINE_TEMPLATE_NAME_INVALID', message: 'A routine template name of up to 120 characters is required' });
    if (!input.days.length) throw new BadRequestException({ code: 'SALA_ROUTINE_TEMPLATE_DAYS_REQUIRED', message: 'At least one day is required' });
    this.validateRoutine(input);
    return name;
  }
  private async validateRoutineExercises(tx: Prisma.TransactionClient, input: { days: RoutineDayDto[] }): Promise<void> {
      const exerciseIds = [...new Set(input.days.flatMap((day) => day.exercises.map((exercise) => exercise.exerciseDefinitionId)))];
      const validExercises = await tx.exerciseDefinition.count({ where: { id: { in: exerciseIds }, isActive: true } });
      if (validExercises !== exerciseIds.length) throw new BadRequestException({ code: 'SALA_EXERCISE_INVALID', message: 'Every routine exercise must reference an active catalog exercise' });
  }
  private routineTemplateInclude() {
    return { days: { orderBy: { position: 'asc' }, include: { exercises: { orderBy: { position: 'asc' }, include: { exerciseDefinition: true } } } } } as const;
  }
  private routineContent(days: RoutineDayDto[]) {
    return days.map((day, dayIndex) => ({ position: dayIndex + 1, name: this.optionalText(day.name), exercises: { create: day.exercises.map((exercise, exerciseIndex) => ({ exerciseDefinitionId: exercise.exerciseDefinitionId, blockPosition: exercise.blockPosition ?? null, position: exerciseIndex + 1, series: this.optionalText(exercise.series), repetitions: this.optionalText(exercise.repetitions), duration: this.optionalText(exercise.duration), load: this.optionalText(exercise.load), rest: this.optionalText(exercise.rest), notes: this.optionalText(exercise.notes) })) } }));
  }
  private async currentAndScheduledRoutineIds(tx: Prisma.TransactionClient, where: Prisma.RoutineWhereInput): Promise<string[]> {
    const routines = await tx.routine.findMany({ where });
    const people = new Set(routines.map(r => r.personId));
    return [...people].flatMap(personId => routinePresentation(routines.filter(r => r.personId === personId), this.todayOperational()).filter(r => r.status !== 'HISTORICAL').map(r => r.id));
  }
  async listRoutines(personId: string, actor?: InternalActor, onlineStudentId?: string) {
    if (!actor) return this.presentRoutines(await this.routinesFor(personId, {}));
    await this.people.assertVisible(personId, actor);
    const scope = visibleOnlineStudents(actor);
    const inPerson = await this.prisma.salaParticipation.findFirst({
      where: { personId, endDate: null, plan: { isOnline: false } }, select: { id: true },
    });
    if (!onlineStudentId && inPerson) {
      const [current, history] = await Promise.all([
        this.routinesFor(personId, { onlineStudentId: null }),
        this.routinesFor(personId, { onlineStudent: { ...scope, endDate: { not: null } } }),
      ]);
      return this.presentRoutines(current, history);
    }

    const online = await this.prisma.onlineStudent.findFirst({
      where: { personId, ...scope, ...(onlineStudentId ? { id: onlineStudentId } : { endDate: null }) },
      select: { id: true, professorId: true, endDate: true },
    });
    if (onlineStudentId && !online) throw personNotFound();
    const [current, onlineHistory, inPersonHistory] = await Promise.all([
      online?.endDate ? [] : this.routinesFor(personId, { onlineStudentId: online?.id ?? null }),
      this.routinesFor(personId, {
        onlineStudent: { ...scope, endDate: { not: null }, ...(online ? { professorId: online.professorId } : {}) },
      }),
      online && !inPerson ? this.routinesFor(personId, { salaParticipation: { endDate: { not: null } } }) : [],
    ]);
    return this.presentRoutines(current, [...onlineHistory, ...inPersonHistory]);
  }

  trainingAccess(actor: InternalActor): Prisma.RoutineWhereInput {
    return supervisesOnlineStudents(actor) ? {} : { OR: [{ onlineStudentId: null }, { onlineStudent: { is: visibleOnlineStudents(actor) } }] };
  }

  private routinesFor(personId: string, scope: Prisma.RoutineWhereInput) {
    const { days } = this.routineTemplateInclude();
    return this.prisma.routine.findMany({
      where: { personId, ...scope },
      include: {
        _count: { select: { trainingRecords: true } },
        days: { ...days, include: { ...days.include, _count: { select: { weights: true } } } },
      },
      orderBy: { version: 'desc' },
    });
  }

  private presentRoutines(
    routines: Awaited<ReturnType<SalaService['routinesFor']>>,
    historical: Awaited<ReturnType<SalaService['routinesFor']>> = [],
  ) {
    const hasRecords = (routine: Pick<(typeof routines)[number], '_count' | 'days'>) =>
      routine._count.trainingRecords > 0 || routine.days.some(day => day._count.weights > 0);
    const presented = routinePresentation(routines, this.todayOperational());
    const cancelled = routines.filter(r => r.cancelledAt && hasRecords(r) && !presented.some(p => p.id === r.id)).map(r => ({ ...r, effectiveFrom: r.effectiveFrom.toISOString().slice(0,10), effectiveUntil: null, status: 'HISTORICAL' as const }));
    const ended = historical.flatMap(routine => {
      const period = routinePeriods([routine])[0];
      if ((!period || period.from === period.until) && !hasRecords(routine)) return [];
      return [{
        ...routine, effectiveFrom: routine.effectiveFrom.toISOString().slice(0, 10),
        effectiveUntil: period?.until ?? null, status: 'HISTORICAL' as const,
      }];
    });
    return [...presented, ...cancelled, ...ended].map(routine => ({
      ...routine,
      days: routine.days.map(({ _count, ...day }) => { void _count; return day; }),
      hasTrainingRecords: hasRecords(routine),
    })).sort((a, b) => b.version - a.version);
  }
  private async assertRoutineAccess(ref: { onlineStudentId: string | null }, actor: InternalActor | undefined, tx: Prisma.TransactionClient = this.prisma) {
    if (actor && ref.onlineStudentId && !await tx.onlineStudent.findFirst({
      where: { id: ref.onlineStudentId, ...visibleOnlineStudents(actor, true) }, select: { id: true },
    })) throw new NotFoundException({ code: 'SALA_ROUTINE_NOT_FOUND', message: 'No encontramos esa rutina.' });
  }

  private async assertActiveRoutineOwner(
    tx: Prisma.TransactionClient,
    personId: string,
    owner: { salaParticipationId?: string | null; onlineStudentId?: string | null },
    actor?: InternalActor,
  ) {
    if (owner.onlineStudentId) {
      await this.assertRoutineAccess({ onlineStudentId: owner.onlineStudentId }, actor, tx);
      if (await tx.onlineStudent.findFirst({ where: { id: owner.onlineStudentId, personId, endDate: null }, select: { id: true } })) return;
      throw new BadRequestException({ code: 'ONLINE_STUDENT_ACTIVE_REQUIRED', message: 'Se requiere un seguimiento online vigente.' });
    }
    if (!owner.salaParticipationId || !await tx.salaParticipation.findFirst({
      where: { id: owner.salaParticipationId, personId, endDate: null, plan: { isOnline: false } }, select: { id: true },
    })) throw new BadRequestException({ code: 'SALA_ACTIVE_PARTICIPATION_REQUIRED', message: 'Se requiere una participación activa en Sala.' });
  }

  private async lockRoutine(tx: Prisma.TransactionClient, id: string, actor?: InternalActor) {
    const reference = await tx.routine.findUnique({ where: { id } });
    if (!reference) throw new NotFoundException({ code: 'SALA_ROUTINE_NOT_FOUND', message: 'No encontramos esa rutina.' });
    await tx.$queryRaw`SELECT id FROM people WHERE id = ${reference.personId}::uuid FOR UPDATE`;
    await this.assertRoutineAccess(reference, actor, tx);
    const versions = await tx.routine.findMany({ where: { personId: reference.personId, onlineStudentId: reference.onlineStudentId }, include: this.routineTemplateInclude() });
    return { versions, routine: versions.find(r => r.id === id)! };
  }
  async updateActiveRoutineExercises(id: string, input: UpdateActiveRoutineExercisesDto, actor?: InternalActor) {
    return this.prisma.$transaction(async tx => {
      const { routine, versions } = await this.lockRoutine(tx, id, actor);
      if (routine.cancelledAt || routineForDate(versions, this.todayOperational())?.id !== id) throw new BadRequestException({ code: 'SALA_ROUTINE_NOT_ACTIVE', message: 'Esta rutina ya no es la vigente. Actualizá la ficha antes de modificar sus ejercicios.' });
      await this.assertActiveRoutineOwner(tx, routine.personId, routine, actor);
      const invalid = () => new BadRequestException({ code: 'SALA_ROUTINE_EXERCISES_INVALID', message: 'Los días o ejercicios no corresponden a esta rutina. Actualizá la ficha.' });
      const existingIds = input.days.filter(d => d.id).map(d => d.id!);
      if (existingIds.length !== routine.days.length || new Set(existingIds).size !== routine.days.length || routine.days.some(d => !existingIds.includes(d.id))) throw invalid();
      const newDays: RoutineDayDto[] = [];
      let seenNew = false;
      for (const proposed of input.days) {
        if (!proposed.id) {
          seenNew = true;
          if (!proposed.name?.trim() || proposed.name.trim().length > 120 || !proposed.exercises.length || proposed.exercises.some(e => e.id || !e.exerciseDefinitionId)) throw invalid();
          const day = { name: proposed.name, exercises: proposed.exercises.map(e => ({ ...e, exerciseDefinitionId: e.exerciseDefinitionId! })) };
          this.validateRoutine({ days: [day] });
          await this.validateRoutineExercises(tx, { days: [day] });
          newDays.push(day);
          continue;
        }
        const day = routine.days.find(d => d.id === proposed.id);
        if (!day || seenNew) throw invalid();
        const existingExercises = new Map(day.exercises.map(exercise => [exercise.id, exercise]));
        const kept = proposed.exercises.filter(e => e.id).map(e => e.id!);
        if (new Set(kept).size !== kept.length) throw invalid();

        const existingBlocks = new Set(day.exercises.flatMap(e => e.blockPosition === null || e.blockPosition === 0 ? [] : [e.blockPosition]));
        const grouped = existingBlocks.size > 0;
        const fields = ['series', 'repetitions', 'duration', 'load', 'rest', 'notes'] as const;
        const entries = proposed.exercises.map(entry => {
          const existing = entry.id ? existingExercises.get(entry.id) : undefined;
          if (entry.id ? !existing || entry.exerciseDefinitionId !== undefined : !entry.exerciseDefinitionId) throw invalid();
          const blockPosition = entry.blockPosition === undefined ? existing?.blockPosition ?? null : entry.blockPosition;
          if (blockPosition !== 0 && grouped !== (blockPosition !== null)) throw invalid();
          const text = Object.fromEntries(fields.map(field => [
            field, entry[field] === undefined ? existing?.[field] ?? null : this.optionalText(entry[field]),
          ])) as Record<(typeof fields)[number], string | null>;
          return { ...text, id: existing?.id, exerciseDefinitionId: existing?.exerciseDefinitionId ?? entry.exerciseDefinitionId!, blockPosition };
        });
        if (grouped && !entries.length) throw invalid();

        // Preserve the submitted warm-up order and the existing order in regular blocks.
        const ordered = entries.sort((a, b) => {
          const blockOrder = (a.blockPosition ?? 1) - (b.blockPosition ?? 1);
          if (blockOrder || a.blockPosition === 0) return blockOrder;
          return (existingExercises.get(a.id ?? '')?.position ?? Number.MAX_SAFE_INTEGER)
            - (existingExercises.get(b.id ?? '')?.position ?? Number.MAX_SAFE_INTEGER);
        });
        // Older requests can omit a whole block while still using the original positions.
        const usesOriginalPositions = grouped && proposed.exercises.every(entry => entry.blockPosition === 0 || (entry.id
          ? entry.blockPosition === undefined
          : entry.blockPosition != null && existingBlocks.has(entry.blockPosition)));
        const positions = [...new Set(ordered.flatMap(e => e.blockPosition ? [e.blockPosition] : []))];
        const finalEntries = usesOriginalPositions ? ordered.map(entry => ({
          ...entry, blockPosition: entry.blockPosition === 0 ? 0 : positions.indexOf(entry.blockPosition!) + 1,
        })) : ordered;
        this.validateRoutine({ days: [{ exercises: finalEntries }] });
        await this.validateRoutineExercises(tx, { days: [{ exercises: finalEntries.filter(e => !e.id) }] });

        if (proposed.name !== undefined) {
          const name = this.optionalText(proposed.name);
          if (name !== day.name) await tx.routineDay.update({ where: { id: day.id }, data: { name } });
        }
        await tx.routineExercise.deleteMany({ where: { routineDayId: day.id, id: { notIn: kept } } });
        // Move only rows that change position above both ranges to avoid transient UNIQUE conflicts.
        const offset = Math.max(0, ...day.exercises.map(e => e.position)) + finalEntries.length + 1;
        for (const [index, entry] of finalEntries.entries()) {
          if (entry.id && existingExercises.get(entry.id)!.position !== index + 1) {
            await tx.routineExercise.update({ where: { id: entry.id }, data: { position: offset + index } });
          }
        }
        for (const [index, { id: exerciseId, ...entry }] of finalEntries.entries()) {
          const position = index + 1;
          if (exerciseId) {
            const existing = existingExercises.get(exerciseId)!;
            const changes: Prisma.RoutineExerciseUpdateInput = {};
            if (position !== existing.position) changes.position = position;
            if (entry.blockPosition !== existing.blockPosition) changes.blockPosition = entry.blockPosition;
            for (const field of fields) if (entry[field] !== existing[field]) changes[field] = entry[field];
            if (Object.keys(changes).length) await tx.routineExercise.update({ where: { id: exerciseId }, data: changes });
          } else {
            await tx.routineExercise.create({ data: { ...entry, routineDayId: day.id, position } });
          }
        }
      }
      const lastPosition = Math.max(0, ...routine.days.map(d => d.position));
      for (const [index, day] of this.routineContent(newDays).entries()) {
        await tx.routineDay.create({ data: { ...day, routineId: id, position: lastPosition + index + 1 } });
      }
      return { id };
    });
  }
  async removeActiveRoutine(id: string, actor?: InternalActor) {
    return this.prisma.$transaction(async tx => {
      const { routine, versions } = await this.lockRoutine(tx, id, actor);
      if (routine.onlineStudentId) await this.assertActiveRoutineOwner(tx, routine.personId, routine, actor);
      if (routine.cancelledAt || routineForDate(versions, this.todayOperational())?.id !== id) throw new BadRequestException({ code: 'SALA_ROUTINE_NOT_ACTIVE', message: 'Solo se puede quitar la rutina vigente.' });
      await tx.routine.update({ where: { id }, data: { cancelledAt: new Date(), status: RoutineStatus.HISTORICAL } });
      return { id };
    });
  }
  private async reconcileRoutineStatus(tx: Prisma.TransactionClient, personId: string, onlineStudentId: string | null) {
    const scope = { personId, onlineStudentId };
    await tx.routine.updateMany({ where: { ...scope, status: RoutineStatus.ACTIVE }, data: { status: RoutineStatus.HISTORICAL } });
    const versions = await tx.routine.findMany({ where: scope });
    const latest = routineForDate(versions, this.todayOperational());
    if (latest) await tx.routine.update({ where: { id: latest.id }, data: { status: RoutineStatus.ACTIVE } });
  }
  async updateScheduledRoutine(id: string, input: UpdateScheduledRoutineDto, actor?: InternalActor) {
    return this.prisma.$transaction(async tx => {
      const { routine, versions } = await this.lockRoutine(tx, id, actor);
      if (routine.onlineStudentId) await this.assertActiveRoutineOwner(tx, routine.personId, routine, actor);
      const today = this.todayOperational();
      if (routine.cancelledAt || routine.effectiveFrom.toISOString().slice(0, 10) <= today) throw new BadRequestException({ code: 'SALA_ROUTINE_NOT_SCHEDULED', message: 'Esta rutina ya no es una programación futura. Actualizá la ficha.' });
      const effectiveFrom = new Date(input.effectiveFrom + 'T00:00:00Z');
      if (Number.isNaN(effectiveFrom.getTime()) || effectiveFrom.toISOString().slice(0, 10) !== input.effectiveFrom || input.effectiveFrom < today) throw new BadRequestException({ code: 'SALA_ROUTINE_DATE_INVALID', message: 'Elegí hoy o una fecha futura válida.' });
      const ordered = versions.filter(r => !r.cancelledAt).sort((a,b) => a.version - b.version);
      const index = ordered.findIndex(r => r.id === id);
      if ((ordered[index - 1] && effectiveFrom < ordered[index - 1]!.effectiveFrom) || (ordered[index + 1] && effectiveFrom > ordered[index + 1]!.effectiveFrom)) throw new BadRequestException({ code: 'SALA_ROUTINE_DATE_ORDER', message: 'La fecha debe respetar el orden de las otras rutinas.' });
      const records = await tx.salaTrainingRecord.findMany({ where: { personId: routine.personId, routine: { onlineStudentId: routine.onlineStudentId } } });
      if (input.days && (records.some(r => r.routineId === id) || await tx.salaRoutineWeight.count({ where: { routineId: id } }))) throw new BadRequestException({ code: 'SALA_ROUTINE_HAS_RECORDS', message: 'Esta rutina tiene entrenamientos. Solo podés modificar la fecha.' });
      const proposed = versions.map(r => r.id === id ? { ...r, effectiveFrom } : r);
      const allowsRecord = (periods: typeof versions, record: typeof records[number]) => record.month
        ? routineAllowsMonth(periods, record.routineId, record.month)
        : Boolean(record.date && routineForDate(periods, record.date.toISOString().slice(0,10))?.id === record.routineId);
      // Existing zero-length historical periods and cancelled versions remain history.
      // A reschedule must not invalidate any previously permitted record.
      if (records.some(r => versions.some(v => v.id === r.routineId && !v.cancelledAt) && (r.routineId === id || allowsRecord(versions, r)) && !allowsRecord(proposed, r))) throw new BadRequestException({ code: 'SALA_ROUTINE_DATE_ORDER', message: 'La fecha dejaría entrenamientos fuera de su período.' });
      if (input.days) {
        this.validateRoutine({ days: input.days });
        await this.validateRoutineExercises(tx, { days: input.days });
        await tx.routineDay.deleteMany({ where: { routineId: id } });
      }
      await tx.routine.update({ where: { id }, data: { effectiveFrom, ...(input.days ? { days: { create: this.routineContent(input.days) } } : {}) } });
      await this.reconcileRoutineStatus(tx, routine.personId, routine.onlineStudentId);
      return { id };
    });
  }
  async cancelScheduledRoutine(id: string, actor?: InternalActor) {
    return this.prisma.$transaction(async tx => {
      const { routine } = await this.lockRoutine(tx, id, actor);
      if (routine.onlineStudentId) await this.assertActiveRoutineOwner(tx, routine.personId, routine, actor);
      if (routine.cancelledAt || routine.effectiveFrom.toISOString().slice(0,10) <= this.todayOperational()) throw new BadRequestException({ code: 'SALA_ROUTINE_NOT_SCHEDULED', message: 'Solo se pueden eliminar programaciones futuras.' });
      await tx.routine.update({ where: { id }, data: { cancelledAt: new Date(), status: RoutineStatus.HISTORICAL } });
      await this.reconcileRoutineStatus(tx, routine.personId, routine.onlineStudentId);
      return { id };
    });
  }
  async replaceRoutine(input: ReplaceRoutineDto, failureAfterArchive = false, actor?: InternalActor) {
    if (input.salaParticipationId && input.onlineStudentId) throw new BadRequestException({
      code: 'SALA_ROUTINE_OWNER_INVALID', message: 'Elegí una sola vinculación para la rutina.',
    });
    this.validateRoutine(input);
    const date = input.effectiveFrom ?? this.todayOperational();
    const effectiveFrom = new Date(`${date}T00:00:00Z`);
    if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(effectiveFrom.getTime()) || effectiveFrom.toISOString().slice(0, 10) !== date) throw new BadRequestException({ code: 'SALA_ROUTINE_DATE_INVALID', message: 'Elegí una fecha de inicio válida.' });
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM people WHERE id = ${input.personId}::uuid FOR UPDATE`;
      if (actor) await this.people.assertVisible(input.personId, actor, tx);
      await this.assertActiveRoutineOwner(tx, input.personId, input, actor);
      const scope = { personId: input.personId, onlineStudentId: input.onlineStudentId ?? null };
      await this.validateRoutineExercises(tx, input);
      const latest = await tx.routine.findFirst({ where: { ...scope, cancelledAt: null }, orderBy: { version: 'desc' } });
      if (latest && effectiveFrom < latest.effectiveFrom) throw new BadRequestException({ code: 'SALA_ROUTINE_DATE_ORDER', message: 'Primero editá o eliminá la próxima programación: la nueva rutina no puede comenzar antes de la última asignada.' });
      const currentVersion = await tx.routine.aggregate({ where: { personId: input.personId }, _max: { version: true } });
      await tx.routine.updateMany({ where: { ...scope, status: RoutineStatus.ACTIVE }, data: { status: RoutineStatus.HISTORICAL } });
      if (failureAfterArchive) throw new Error('SIMULATED_ROUTINE_REPLACEMENT_FAILURE');
      return tx.routine.create({ data: { personId: input.personId, salaParticipationId: input.salaParticipationId ?? null, onlineStudentId: input.onlineStudentId ?? null, effectiveFrom, status: RoutineStatus.ACTIVE, version: (currentVersion._max.version ?? 0) + 1, days: { create: input.days.map((day, dayIndex) => ({ position: dayIndex + 1, name: this.optionalText(day.name), exercises: { create: day.exercises.map((exercise, exerciseIndex) => ({ exerciseDefinitionId: exercise.exerciseDefinitionId, blockPosition: exercise.blockPosition ?? null, position: exerciseIndex + 1, series: this.optionalText(exercise.series), repetitions: this.optionalText(exercise.repetitions), duration: this.optionalText(exercise.duration), load: this.optionalText(exercise.load), rest: this.optionalText(exercise.rest), notes: this.optionalText(exercise.notes) })) } })) } }, include: { days: { orderBy: { position: 'asc' }, include: { exercises: { orderBy: { position: 'asc' }, include: { exerciseDefinition: true } } } } } });
    });
  }
  async duplicateRoutine(id: string, effectiveFrom?: string, actor?: InternalActor) {
    const source = await this.prisma.routine.findUnique({ where: { id }, include: { days: { orderBy: { position: 'asc' }, include: { exercises: { orderBy: { position: 'asc' } } } } } });
    if (!source) throw new NotFoundException({ code: 'SALA_ROUTINE_NOT_FOUND', message: 'Routine not found' });
    await this.assertRoutineAccess(source, actor);
    const online = source.onlineStudentId ? await this.prisma.onlineStudent.findUnique({
      where: { id: source.onlineStudentId }, select: { professorId: true },
    }) : null;
    const owner = online
      ? await this.prisma.onlineStudent.findFirst({ where: { personId: source.personId, professorId: online.professorId, endDate: null }, select: { id: true } }).then(link => ({ onlineStudentId: link?.id }))
      : await this.prisma.salaParticipation.findFirst({ where: { personId: source.personId, endDate: null }, select: { id: true } }).then(link => ({ salaParticipationId: link?.id }));
    if (online && !('onlineStudentId' in owner && owner.onlineStudentId)) {
      throw new BadRequestException({ code: 'ONLINE_STUDENT_ACTIVE_REQUIRED', message: 'Se requiere un seguimiento online vigente.' });
    }
    return this.replaceRoutine({ ...(effectiveFrom ? { effectiveFrom } : {}), personId: source.personId,
      ...('onlineStudentId' in owner && owner.onlineStudentId ? { onlineStudentId: owner.onlineStudentId } : {}),
      ...('salaParticipationId' in owner && owner.salaParticipationId ? { salaParticipationId: owner.salaParticipationId } : {}), days: source.days.map((day) => ({ name: day.name, exercises: day.exercises.map((exercise) => ({ exerciseDefinitionId: exercise.exerciseDefinitionId, blockPosition: exercise.blockPosition ?? null, series: exercise.series, repetitions: exercise.repetitions, duration: exercise.duration, load: exercise.load, rest: exercise.rest, notes: exercise.notes })) })) }, false, actor);
  }
  async listPhysicalTests() {
    return this.prisma.physicalTestDefinition.findMany({ where: { isActive: true }, select: physicalTestSelect, orderBy: { name: 'asc' } });
  }
  private physicalTestData(input: PhysicalTestDefinitionDto) {
    if (input.type != null && !['STRENGTH', 'MOBILITY', 'OTHER'].includes(input.type)) throw new BadRequestException({ code: 'SALA_PHYSICAL_TEST_TYPE_INVALID', message: 'Tipo de test inválido.' });
    return { name: input.name.trim(), type: input.type ?? null, description: this.optionalText(input.description) };
  }
  private physicalTestError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') throw new ConflictException({ code: 'SALA_PHYSICAL_TEST_DUPLICATE', message: 'Ya existe un test con ese nombre.' });
      if (error.code === 'P2025') throw new NotFoundException({ code: 'SALA_PHYSICAL_TEST_NOT_FOUND', message: 'No se encontró el test.' });
    }
    throw error;
  }
  async createPhysicalTest(input: PhysicalTestDefinitionDto) {
    const data = this.physicalTestData(input);
    try { return await this.prisma.physicalTestDefinition.create({ data, select: physicalTestSelect }); }
    catch (error) { this.physicalTestError(error); }
  }
  async updatePhysicalTest(id: string, input: PhysicalTestDefinitionDto) {
    const data = this.physicalTestData(input);
    try { return await this.prisma.physicalTestDefinition.update({ where: { id }, data, select: physicalTestSelect }); }
    catch (error) { this.physicalTestError(error); }
  }
  async retirePhysicalTest(id: string) {
    try { return await this.prisma.physicalTestDefinition.update({ where: { id }, data: { isActive: false }, select: physicalTestSelect }); }
    catch (error) { this.physicalTestError(error); }
  }
  private physicalEvaluationResponse(evaluation: Prisma.PhysicalEvaluationGetPayload<{ select: typeof physicalEvaluationSelect }>) {
    return { ...evaluation, evaluationDate: evaluation.evaluationDate.toISOString().slice(0, 10) };
  }
  async listPhysicalEvaluations(personId: string) {
    const evaluations = await this.prisma.physicalEvaluation.findMany({ where: { personId }, select: physicalEvaluationSelect, orderBy: [{ evaluationDate: 'desc' }, { id: 'asc' }] });
    return evaluations.map(evaluation => this.physicalEvaluationResponse(evaluation));
  }
  private async physicalResults(tx: Prisma.TransactionClient, results: PhysicalTestResultDto[], previousIds: string[] = []) {
    if (!results.length || results.some(result => !result.resultText.trim())) throw new BadRequestException({ code: 'SALA_PHYSICAL_RESULTS_REQUIRED', message: 'Ingresá al menos un test con su resultado.' });
    const ids = [...new Set(results.map(result => result.testDefinitionId))];
    const count = await tx.physicalTestDefinition.count({ where: { id: { in: ids }, OR: [{ isActive: true }, { id: { in: previousIds } }] } });
    if (count !== ids.length) throw new BadRequestException({ code: 'SALA_PHYSICAL_TEST_INVALID', message: 'El test no está disponible para esta evaluación.' });
    return results.map(result => ({ testDefinitionId: result.testDefinitionId, resultText: result.resultText.trim() }));
  }
  async createPhysicalEvaluation(input: PhysicalEvaluationDto, actorId: string) {
    return this.prisma.$transaction(async tx => {
      const participation = await tx.salaParticipation.findFirst({ where: { id: input.salaParticipationId, personId: input.personId, endDate: null }, select: { id: true } });
      if (!participation) throw new BadRequestException({ code: 'SALA_ACTIVE_PARTICIPATION_REQUIRED', message: 'An active Sala participation is required' });
      const professor = await tx.internalUser.findUnique({ where: { id: input.professorId }, include: { roles: true } });
      if (!professor || professor.status !== InternalUserStatus.ACTIVE || !professor.roles.some(role => role.role === Role.PROFESSOR)) throw new BadRequestException({ code: 'SALA_PROFESSOR_INVALID', message: 'Professor is not eligible' });
      const results = await this.physicalResults(tx, input.results);
      const evaluation = await tx.physicalEvaluation.create({ data: { personId: input.personId, salaParticipationId: input.salaParticipationId, professorId: input.professorId, evaluationDate: this.date(input.evaluationDate), createdBy: actorId, observation: this.optionalText(input.observation), results: { create: results } }, select: physicalEvaluationSelect });
      return this.physicalEvaluationResponse(evaluation);
    });
  }
  async correctPhysicalEvaluation(id: string, input: CorrectPhysicalEvaluationDto) {
    return this.prisma.$transaction(async tx => {
      const previous = await tx.physicalEvaluation.findUnique({ where: { id }, select: { results: { select: { testDefinitionId: true } } } });
      if (!previous) throw new NotFoundException({ code: 'SALA_PHYSICAL_EVALUATION_NOT_FOUND', message: 'No se encontró la evaluación.' });
      const results = await this.physicalResults(tx, input.results, previous.results.map(result => result.testDefinitionId));
      const evaluation = await tx.physicalEvaluation.update({ where: { id }, data: { observation: this.optionalText(input.observation), results: { deleteMany: {}, create: results } }, select: physicalEvaluationSelect });
      return this.physicalEvaluationResponse(evaluation);
    });
  }
  async listStudents(actor?: InternalActor): Promise<SalaStudentListItemDto[]> {
    const operationalToday = this.todayOperational();
    const today = this.date(operationalToday);
    const personSelect = { id: true, firstName: true, lastName: true, dni: true } as const;
    const routineSelect = { id: true, version: true, effectiveFrom: true, cancelledAt: true } as const;
    const [participations, online] = await Promise.all([
      this.prisma.salaParticipation.findMany({
        where: { endDate: null, plan: { isOnline: false } },
        select: {
          id: true, startDate: true,
          person: { select: personSelect },
          plan: { select: { id: true, name: true, isOnline: true } },
          mainProfessor: { select: paymentActorSelect },
          routines: { select: routineSelect },
        },
      }),
      this.prisma.onlineStudent.findMany({
        where: { endDate: null, ...(actor ? visibleOnlineStudents(actor) : {}) },
        select: { id: true, startDate: true, person: { select: personSelect }, professor: { select: paymentActorSelect }, routines: { select: routineSelect } },
      }),
    ]);
    const students = [
      ...participations.map(({ id, mainProfessor, ...item }) => ({ ...item, participationId: id, onlineStudentId: null, professor: mainProfessor, modality: 'IN_PERSON' as const })),
      ...online.map(({ id, ...item }) => ({ ...item, participationId: null, onlineStudentId: id, plan: null, modality: 'ONLINE' as const })),
    ].map(({ routines, ...student }) => ({
      ...student,
      ...routineFollowUp(routines, operationalToday),
    }));
    const noticeRoutineIds = students.flatMap(student =>
      student.routineIdForNotice ? [student.routineIdForNotice] : []);
    const [completeRoutines, payments] = await Promise.all([
      this.training.completedRoutineIds(noticeRoutineIds),
      this.prisma.salaPayment.findMany({
        where: { personId: { in: participations.map(item => item.person.id) }, reversal: null },
        select: { personId: true, coverageStartDate: true, coverageEndDate: true, paidAt: true },
        orderBy: { paidAt: 'desc' },
      }),
    ]);
    const byPerson = new Map<string, typeof payments>();
    for (const payment of payments) {
      const rows = byPerson.get(payment.personId) ?? [];
      rows.push(payment);
      byPerson.set(payment.personId, rows);
    }
    return students.map(({ participationId, onlineStudentId, modality, startDate, person, plan, professor, routineStatus, routineChangeInDays, routineIdForNotice }) => {
      const rows = modality === 'IN_PERSON' ? byPerson.get(person.id) ?? [] : [];
      const end = this.continuousValidityEnd(rows, today);
      return {
        id: person.id, participationId, onlineStudentId, modality, participationStartDate: startDate.toISOString().slice(0, 10),
        firstName: person.firstName, lastName: person.lastName, dni: person.dni, plan, professor,
        routineStatus,
        routineChangeInDays,
        routineTrainingComplete: routineIdForNotice !== null && completeRoutines.has(routineIdForNotice),
        hasValidAccess: end !== null, validUntil: end?.toISOString().slice(0, 10) ?? null,
        lastPaymentPaidAt: rows[0]?.paidAt.toISOString().slice(0, 10) ?? null,
      };
    }).sort((a, b) => a.lastName.localeCompare(b.lastName, 'es') || a.firstName.localeCompare(b.firstName, 'es'));
  }

  async dashboard(date: string): Promise<SalaDashboardDto> {
    const agenda = await this.agenda(date);
    const entries = agenda.flatMap((group) => group.people);
    const today = this.todayOperational();
    const now = new Date();
    const [withoutRoutine, withoutValidity] = await Promise.all([
      this.prisma.salaParticipation.findMany({
        where: { endDate: null, plan: { isOnline: false } },
        select: { personId: true, routines: { select: { id: true, version: true, effectiveFrom: true, cancelledAt: true } } }, orderBy: { personId: 'asc' },
      }),
      this.prisma.salaParticipation.findMany({
        where: { endDate: null, plan: { isOnline: false }, person: { salaPayments: { none: { coverageStartDate: { lte: this.date(today) }, coverageEndDate: { gte: this.date(today) }, reversal: null } } } },
        select: { personId: true }, orderBy: { personId: 'asc' },
      }),
    ]);
    const upcomingByTime = new Map<string, SalaDashboardPersonDto[]>();
    for (const entry of entries) {
      if (entry.origin !== SalaOccurrenceOrigin.FIXED && entry.origin !== SalaOccurrenceOrigin.ONE_OFF) continue;
      if (entry.status === SalaOccurrenceStatus.CANCELLED) continue;
      if (date === today && this.operationalStart(date, this.time(entry.startTime)) < now) continue;
      const people = upcomingByTime.get(entry.startTime) ?? [];
      people.push({ id: entry.person.id, firstName: entry.person.firstName, lastName: entry.person.lastName, origin: entry.origin });
      upcomingByTime.set(entry.startTime, people);
    }
    const followUp = (rows: { personId: string }[]) => ({ count: rows.length, personIds: rows.map((row) => row.personId) });
    return {
      date,
      expected: entries.filter((entry) => entry.origin === SalaOccurrenceOrigin.FIXED || entry.origin === SalaOccurrenceOrigin.ONE_OFF).length,
      attended: entries.filter((entry) => entry.status === SalaOccurrenceStatus.ATTENDED).length,
      cancelledOrAbsent: entries.filter((entry) => entry.status === SalaOccurrenceStatus.CANCELLED || entry.status === SalaOccurrenceStatus.ABSENT).length,
      upcoming: [...upcomingByTime.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(0, 3)
        .map(([startTime, people]) => ({ startTime, total: people.length, people: people.slice(0, 3) })),
      withoutRoutine: followUp(withoutRoutine.filter(row => !routineForDate(row.routines, today))),
      withoutValidity: followUp(withoutValidity),
    };
  }
  async agenda(date: string) {
    const day = this.date(date);
    const personSelect = { id: true, firstName: true, lastName: true, dni: true } as const;
    const availability = await this.availability(date);
    const [windows, explicit, participations, payments] = await Promise.all([
      this.prisma.salaScheduleSlot.findMany({ where: { weekday: this.weekday(day), startsAt: { lte: day }, OR: [{ endedAt: null }, { endedAt: { gte: day } }] }, include: { fixedBookings: { where: { startDate: { lte: day }, OR: [{ endDate: null }, { endDate: { gte: day } }] }, include: { person: { select: personSelect }, serviceType: true, salaParticipation: { include: { mainProfessor: { select: { id: true, firstName: true, lastName: true } } } } } }, reservations: { where: { date: day }, include: { person: { select: personSelect }, serviceType: true, salaParticipation: { include: { mainProfessor: { select: { id: true, firstName: true, lastName: true } } } } } } } }),
      this.prisma.salaOccurrence.findMany({ where: { date: day }, include: { serviceType: true, person: { select: personSelect }, fixedSalaBooking: { include: { serviceType: true, salaParticipation: { include: { mainProfessor: { select: { id: true, firstName: true, lastName: true } } } } } }, oneOffReservation: { include: { serviceType: true, salaParticipation: { include: { mainProfessor: { select: { id: true, firstName: true, lastName: true } } } } } } } }),
      this.prisma.salaParticipation.findMany({ where: { startDate: { lte: day }, OR: [{ endDate: null }, { endDate: { gte: day } }] }, include: { mainProfessor: { select: { id: true, firstName: true, lastName: true } } }, orderBy: { startDate: 'desc' } }),
      this.prisma.salaPayment.findMany({ where: { coverageStartDate: { lte: day }, coverageEndDate: { gte: day } }, include: { reversal: true } }),
    ]);
    return availability.map((state) => {
      const window = windows.find((candidate) => candidate.id === state.scheduleSlotId)!;
      const blockStart = this.parseMinutes(state.startTime);
      const occupies = (booking: { startTime: Date | null; serviceDurationMinutes: number | null; serviceType: { durationMinutes: number } | null }): boolean => { const start = booking.startTime ? this.minutes(booking.startTime) : this.minutes(window.startTime); const duration = booking.serviceDurationMinutes ?? booking.serviceType?.durationMinutes ?? SALA_DEFAULT_DURATION_MINUTES; return start < blockStart + 15 && blockStart < start + duration; };
      const startsInBlock = (booking: { startTime: Date | null }): boolean => (booking.startTime ? this.minutes(booking.startTime) : this.minutes(window.startTime)) === blockStart;
      type AgendaDetails = { startTime: string; durationMinutes: number; professional: { id: string; firstName: string; lastName: string } | null; service: { name: string } | null };
      const details = (booking: { startTime: Date | null; serviceDurationMinutes: number | null; serviceType: { name: string; durationMinutes: number } | null; salaParticipation: { mainProfessor: { id: string; firstName: string; lastName: string } } }): AgendaDetails => ({ startTime: this.formatMinutes(booking.startTime ? this.minutes(booking.startTime) : this.minutes(window.startTime)), durationMinutes: booking.serviceDurationMinutes ?? booking.serviceType?.durationMinutes ?? SALA_DEFAULT_DURATION_MINUTES, professional: booking.salaParticipation.mainProfessor, service: booking.serviceType ? { name: booking.serviceType.name } : null });
      const entries = new Map<string, { person: typeof window.fixedBookings[number]['person']; origin: SalaOccurrenceOrigin; status: SalaOccurrenceStatus | 'PENDING_PAYMENT'; sourceId: string; isMaterialized: boolean; cancelledForNonPayment: boolean; details: AgendaDetails }>();
      for (const booking of window.fixedBookings.filter((item) => occupies(item) && startsInBlock(item))) {
        const startsAt = this.operationalStart(date, booking.startTime ?? window.startTime);
        const paid = payments.some((payment) => payment.personId === booking.personId && this.paymentCoversDate(payment, day, startsAt));
        const pending = !paid && (startsAt > new Date() || booking.createdAt <= startsAt);
        entries.set(`fixed:${booking.id}`, { person: booking.person, origin: SalaOccurrenceOrigin.FIXED, status: state.isClosed ? SalaOccurrenceStatus.CANCELLED : pending ? 'PENDING_PAYMENT' : SalaOccurrenceStatus.RESERVED, sourceId: booking.id, isMaterialized: false, cancelledForNonPayment: false, details: details(booking) });
      }
      for (const reservation of window.reservations.filter((item) => occupies(item) && startsInBlock(item))) entries.set(`oneOff:${reservation.id}`, { person: reservation.person, origin: SalaOccurrenceOrigin.ONE_OFF, status: reservation.cancelledAt || state.isClosed ? SalaOccurrenceStatus.CANCELLED : SalaOccurrenceStatus.RESERVED, sourceId: reservation.id, isMaterialized: false, cancelledForNonPayment: false, details: details(reservation) });
      for (const occurrence of explicit.filter((item) => item.scheduleSlotId === window.id)) {
        const key = occurrence.fixedSalaBookingId ? `fixed:${occurrence.fixedSalaBookingId}` : occurrence.oneOffReservationId ? `oneOff:${occurrence.oneOffReservationId}` : `spontaneous:${occurrence.id}`;
        if (!entries.has(key) && (occurrence.origin !== SalaOccurrenceOrigin.SPONTANEOUS || this.minutes(occurrence.startTime ?? window.startTime) !== blockStart)) continue;
        const source = occurrence.fixedSalaBooking ?? occurrence.oneOffReservation;
        const fallback = { startTime: this.formatMinutes(this.minutes(occurrence.startTime ?? window.startTime)), durationMinutes: occurrence.serviceDurationMinutes ?? occurrence.serviceType?.durationMinutes ?? SALA_DEFAULT_DURATION_MINUTES, service: occurrence.serviceType ? { name: occurrence.serviceType.name } : null, professional: participations.find((participation) => participation.personId === occurrence.personId)?.mainProfessor ?? null };
        entries.set(key, { person: occurrence.person, origin: occurrence.origin, status: occurrence.status, sourceId: occurrence.fixedSalaBookingId ?? occurrence.oneOffReservationId ?? occurrence.id, isMaterialized: true, cancelledForNonPayment: Boolean(occurrence.cancelledForNonPaymentAt), details: source ? details(source) : fallback });
      }
      const people = [...entries.values()].map((value) => ({ personId: value.person.id, person: value.person, origin: value.origin, status: value.status, sourceId: value.sourceId, isMaterialized: value.isMaterialized, cancelledForNonPayment: value.cancelledForNonPayment, ...value.details }));
      return { slot: { id: state.slotId, scheduleSlotId: window.id, weekday: window.weekday, startTime: state.startTime, durationMinutes: 15 }, capacity: state.capacity, reserved: state.reserved, available: state.available, isOverbooked: state.isOverbooked, isClosed: state.isClosed, people };
    });
  }
  async checkInByDni(input: CheckInByDniDto, actorId: string, now = new Date()) {
    const dni = input.dni.replace(/\D/g, '');
    const person = await this.prisma.person.findUnique({ where: { normalizedDni: dni }, select: { id: true, firstName: true, lastName: true } });
    const date = this.todayOperational(now);
    const denied = (status: string, message: string) => ({ status, message });
    const messages = {
      registered: '¡Asistencia registrada! Que tengas un buen entrenamiento.',
      already: 'Ya registraste tu asistencia a este turno.',
      early: (time: string) => `Tu ingreso todavía no está habilitado. Podés registrarte desde las ${time}.`,
      late: (time: string) => `Finalizó el horario de ingreso. Podías registrarte hasta las ${time}. Consultá con un profesor.`,
      expired: 'Tu plan está vencido. No pudimos registrar tu asistencia. Acercate a recepción para renovar.',
      noBooking: 'No tenés un turno reservado para este horario. Consultá con un profesor.',
      cancelled: 'Este turno fue cancelado. Consultá con un profesor.',
      notFound: 'No encontramos un alumno activo con ese DNI. Revisalo o consultá en recepción.',
      manual: 'No pudimos registrar automáticamente tu asistencia. Consultá con un profesor.',
    };
    const activeParticipation = person
      ? await this.prisma.salaParticipation.findFirst({ where: { personId: person.id, endDate: null }, select: { id: true, plan: { select: { isOnline: true } } } })
      : null;
    if (!person || !activeParticipation) return denied('NOT_FOUND', messages.notFound);
    if (activeParticipation.plan.isOnline) return denied('NO_BOOKING', 'La modalidad Online no utiliza turnos presenciales.');
    const groups = await this.agenda(date);
    const entries = groups.flatMap((group) => group.people).filter((entry) => entry.personId === person.id);
    const unique = [...new Map(entries.map((entry) => [`${entry.origin}:${entry.sourceId}`, entry])).values()];
    const windowFor = (entry: typeof unique[number]) => {
      const startsAt = this.operationalStart(date, this.time(entry.startTime));
      return { startsAt, opensAt: new Date(startsAt.getTime() - 20 * 60_000), closesAt: new Date(startsAt.getTime() + 20 * 60_000) };
    };
    const current = unique.filter((entry) => { const w = windowFor(entry); return now >= w.opensAt && now <= w.closesAt; });
    if (current.some((entry) => entry.origin === SalaOccurrenceOrigin.SPONTANEOUS)) return denied('MANUAL_REVIEW', messages.manual);
    const eligible = current.filter((entry) => entry.status !== SalaOccurrenceStatus.CANCELLED && entry.status !== SalaOccurrenceStatus.ABSENT);
    const targetSet = eligible.length ? eligible : current;
    if (targetSet.length > 1) return denied('MANUAL_REVIEW', messages.manual);
    if (!targetSet.length) {
      if (!unique.length) return denied('NO_BOOKING', messages.noBooking);
      const upcoming = unique.filter((entry) => windowFor(entry).opensAt > now).sort((a, b) => windowFor(a).opensAt.getTime() - windowFor(b).opensAt.getTime())[0];
      if (upcoming) return denied('TOO_EARLY', messages.early(this.formatMinutes(this.minutes(this.time(upcoming.startTime)) - 20)));
      const latest = unique.sort((a, b) => windowFor(b).closesAt.getTime() - windowFor(a).closesAt.getTime())[0]!;
      return denied(latest.status === SalaOccurrenceStatus.CANCELLED ? 'CANCELLED' : 'OUT_OF_WINDOW', latest.status === SalaOccurrenceStatus.CANCELLED ? messages.cancelled : messages.late(this.formatMinutes(this.minutes(this.time(latest.startTime)) + 20)));
    }
    const target = targetSet[0]!;
    if (target.status === SalaOccurrenceStatus.ATTENDED) {
      const validity = await this.validity(person.id, date);
      return { status: 'ALREADY_REGISTERED', message: messages.already, person: `${person.firstName} ${person.lastName}`, startTime: target.startTime, validUntil: validity.validUntil, renewalMessage: this.checkInRenewalMessage(validity.validUntil, date) };
    }
    if (target.status === SalaOccurrenceStatus.CANCELLED) return denied('CANCELLED', messages.cancelled);
    if (target.status === SalaOccurrenceStatus.ABSENT || (target.status !== 'RESERVED' && target.status !== 'PENDING_PAYMENT')) return denied('MANUAL_REVIEW', messages.manual);
    const validity = await this.validity(person.id, date);
    if (!validity.hasValidAccess) return denied('EXPIRED', messages.expired);
    try {
      const saved = await this.prisma.$transaction(async (tx) => {
        const participation = await tx.salaParticipation.findFirst({ where: { personId: person.id, endDate: null }, select: { id: true } });
        if (!participation) return null;
        await this.lockParticipations(tx, [participation.id]);
        const stillActive = await tx.salaParticipation.findFirst({ where: { id: participation.id, startDate: { lte: this.date(date) }, OR: [{ endDate: null }, { endDate: { gte: this.date(date) } }] }, select: { id: true } });
        if (!stillActive) return null;
        await tx.$queryRaw`SELECT id FROM sala_schedule_slots WHERE id = ${groups.find((g) => g.people.some((e) => e.personId === person.id && e.sourceId === target.sourceId))!.slot.scheduleSlotId}::uuid FOR UPDATE`;
        const scheduleSlotId = groups.find((g) => g.people.some((e) => e.personId === person.id && e.sourceId === target.sourceId))!.slot.scheduleSlotId;
        const reference = { personId: person.id, scheduleSlotId, date: this.date(date) };
        const occurrences = await tx.salaOccurrence.findMany({ where: reference });
        const existing = occurrences.find((item) => target.origin === SalaOccurrenceOrigin.FIXED ? item.fixedSalaBookingId === target.sourceId : item.oneOffReservationId === target.sourceId);
        if (existing?.status === SalaOccurrenceStatus.ATTENDED) return { occurrence: existing, already: true };
        if (existing && existing.status !== SalaOccurrenceStatus.RESERVED) return null;
        if (target.origin === SalaOccurrenceOrigin.FIXED) {
          const booking = await tx.fixedSalaBooking.findUnique({ where: { id: target.sourceId }, include: { scheduleSlot: true } });
          if (!booking || booking.personId !== person.id) return null;
          return { occurrence: existing ? await tx.salaOccurrence.update({ where: { id: existing.id }, data: { status: SalaOccurrenceStatus.ATTENDED, lastModifiedBy: actorId } }) : await tx.salaOccurrence.create({ data: { ...reference, startTime: booking.startTime ?? booking.scheduleSlot.startTime, serviceTypeId: booking.serviceTypeId, serviceDurationMinutes: booking.serviceDurationMinutes, fixedSalaBookingId: booking.id, origin: SalaOccurrenceOrigin.FIXED, status: SalaOccurrenceStatus.ATTENDED, createdBy: actorId, lastModifiedBy: actorId } }), already: false };
        }
        if (target.origin === SalaOccurrenceOrigin.ONE_OFF) {
          const reservation = await tx.oneOffReservation.findUnique({ where: { id: target.sourceId }, include: { scheduleSlot: true } });
          if (!reservation || reservation.personId !== person.id || reservation.cancelledAt) return null;
          return { occurrence: existing ? await tx.salaOccurrence.update({ where: { id: existing.id }, data: { status: SalaOccurrenceStatus.ATTENDED, lastModifiedBy: actorId } }) : await tx.salaOccurrence.create({ data: { ...reference, startTime: reservation.startTime ?? reservation.scheduleSlot.startTime, serviceTypeId: reservation.serviceTypeId, serviceDurationMinutes: reservation.serviceDurationMinutes, oneOffReservationId: reservation.id, origin: SalaOccurrenceOrigin.ONE_OFF, status: SalaOccurrenceStatus.ATTENDED, createdBy: actorId, lastModifiedBy: actorId } }), already: false };
        }
        return null;
      });
      if (!saved) return denied('MANUAL_REVIEW', messages.manual);
      const refreshedValidity = await this.validity(person.id, date);
      return { status: saved.already ? 'ALREADY_REGISTERED' : 'REGISTERED', message: saved.already ? messages.already : messages.registered, person: `${person.firstName} ${person.lastName}`, startTime: target.startTime, validUntil: refreshedValidity.validUntil, renewalMessage: this.checkInRenewalMessage(refreshedValidity.validUntil, date) };
    } catch {
      return denied('ERROR', 'No pudimos verificar tu asistencia. Intentá nuevamente.');
    }
  }
  private checkInRenewalMessage(validUntil: string | null, today: string): string | null {
    if (!validUntil) return null;
    const days = (this.date(validUntil).getTime() - this.date(today).getTime()) / 86_400_000;
    if (days === 0) return 'Tu plan vence hoy. Recordá renovarlo para continuar entrenando.';
    if (days === 1) return 'Tu plan vence mañana. Recordá renovarlo.';
    if (days > 1) return `Tu plan vence en ${days} días, el ${validUntil.slice(8, 10)}/${validUntil.slice(5, 7)}.`;
    return null;
  }
  private async spontaneousParticipation(client: Prisma.TransactionClient | PrismaService, personId: string, date: string) {
    const day = this.date(date);
    const participation = await client.salaParticipation.findFirst({
      where: { personId, plan: { isOnline: false }, startDate: { lte: day }, OR: [{ endDate: null }, { endDate: { gte: day } }] },
      include: { plan: true, mainProfessor: { select: { id: true, firstName: true, lastName: true } }, planAssignments: { where: { effectiveFrom: { lte: day } }, orderBy: { effectiveFrom: 'desc' }, take: 1, include: { plan: true } } },
      orderBy: { startDate: 'desc' },
    });
    if (!participation) return null;
    const plan = date < this.todayOperational() ? participation.planAssignments[0]?.plan ?? participation.plan : participation.plan;
    return { participation, plan };
  }
  async getSpontaneousOptions(personId: string, date: string) {
    const resolved = await this.spontaneousParticipation(this.prisma, personId, date);
    if (!resolved || resolved.plan.isOnline) return { eligible: false, services: [] };
    const links = await this.prisma.salaPlanService.findMany({ where: { planId: resolved.plan.id, serviceType: { isSelectable: true } }, include: { serviceType: { select: { id: true, name: true, durationMinutes: true } } }, orderBy: { serviceType: { name: 'asc' } } });
    return { eligible: true, participationId: resolved.participation.id, plan: { id: resolved.plan.id, name: resolved.plan.name }, mainProfessor: resolved.participation.mainProfessor, services: links.map((link) => link.serviceType) };
  }
  async createSpontaneousOccurrence(input: SpontaneousOccurrenceDto, actorId: string) {
    return this.prisma.$transaction((tx) => this.createSpontaneousOccurrenceWithinTransaction(tx, input, actorId));
  }
  private assertSpontaneousOnboardingToday(date: string): void {
    if (date !== this.todayOperational()) throw new BadRequestException({ code: 'SALA_SPONTANEOUS_ONBOARDING_TODAY_ONLY', message: 'El alta desde incorporación espontánea sólo está disponible para hoy.' });
  }
  async joinAndCreateSpontaneousOccurrence(input: JoinSpontaneousSalaDto, actorId: string, actor?: InternalActor) {
    this.assertSpontaneousOnboardingToday(input.date);
    return this.prisma.$transaction(async (tx) => {
      await this.joinWithinTransaction(tx, { ...input, startDate: input.date }, actorId, actor);
      return this.createSpontaneousOccurrenceWithinTransaction(tx, input, actorId);
    });
  }
  async createStudentAndSpontaneousOccurrence(input: CreateSpontaneousSalaStudentDto, actorId: string) {
    this.assertSpontaneousOnboardingToday(input.date);
    const result = await this.prisma.$transaction(async (tx) => {
      const created = await this.people.createWithinTransaction(input, tx);
      await this.joinWithinTransaction(tx, { personId: created.personId, planId: input.planId, mainProfessorId: input.mainProfessorId, startDate: input.date, paperHealthDeclarationSignedOn: input.paperHealthDeclarationSignedOn }, actorId);
      const occurrence = await this.createSpontaneousOccurrenceWithinTransaction(tx, { ...input, personId: created.personId }, actorId);
      return { ...created, occurrence };
    });
    return { person: { ...(await this.people.get(result.personId)), initialPin: result.initialPin }, occurrence: result.occurrence };
  }
  private async createSpontaneousOccurrenceWithinTransaction(tx: Prisma.TransactionClient, input: SpontaneousOccurrenceDto, actorId: string) {
    if (input.date > this.todayOperational()) throw new BadRequestException({ code: 'SALA_SPONTANEOUS_FUTURE_NOT_ALLOWED', message: 'La incorporación espontánea sólo puede registrarse para hoy o una fecha pasada.' });
    const initialParticipation = await this.spontaneousParticipation(tx, input.personId, input.date);
    if (!initialParticipation) throw new BadRequestException({ code: 'SALA_PARTICIPATION_REQUIRED', message: 'La Persona no tiene una participación válida de Sala para esa fecha.' });
    this.assertInPersonBooking(initialParticipation.plan.isOnline);
    await this.lockParticipations(tx, [initialParticipation.participation.id]);
    const day = this.date(input.date);
    await tx.$queryRaw`SELECT id FROM sala_schedule_slots WHERE id = ${input.scheduleSlotId}::uuid FOR UPDATE`;
    const [slot, person, resolved, service, existing, fixed, oneOff] = await Promise.all([
      tx.salaScheduleSlot.findFirst({ where: { id: input.scheduleSlotId, weekday: this.weekday(day), startsAt: { lte: day }, OR: [{ endedAt: null }, { endedAt: { gte: day } }] } }),
      tx.person.findUnique({ where: { id: input.personId }, select: { id: true } }),
      this.spontaneousParticipation(tx, input.personId, input.date),
      input.serviceTypeId ? tx.salaServiceType.findUnique({ where: { id: input.serviceTypeId } }) : Promise.resolve(null),
      tx.salaOccurrence.findMany({ where: { personId: input.personId, date: day, status: { not: SalaOccurrenceStatus.CANCELLED } }, include: { scheduleSlot: true, serviceType: true } }),
      tx.fixedSalaBooking.findMany({ where: { personId: input.personId, startDate: { lte: day }, OR: [{ endDate: null }, { endDate: { gte: day } }] }, include: { scheduleSlot: true, serviceType: true } }),
      tx.oneOffReservation.findMany({ where: { personId: input.personId, date: day, cancelledAt: null }, include: { scheduleSlot: true, serviceType: true } }),
    ]);
    if (!slot) throw new NotFoundException({ code: 'SALA_OCCURRENCE_SLOT_INVALID', message: 'Schedule occurrence not found' });
    if (!person) throw new NotFoundException({ code: 'PERSON_NOT_FOUND', message: 'Person not found' });
    if (!resolved) throw new BadRequestException({ code: 'SALA_PARTICIPATION_REQUIRED', message: 'La Persona no tiene una participación válida de Sala para esa fecha.' });
    if (input.serviceTypeId && (!service || !service.isSelectable)) throw new BadRequestException({ code: 'SALA_SERVICE_TYPE_INVALID', message: 'El Servicio ya no está disponible.' });
    if (service) {
      const link = await tx.salaPlanService.findUnique({ where: { planId_serviceTypeId: { planId: resolved.plan.id, serviceTypeId: service.id } } });
      if (!link) throw new BadRequestException({ code: 'SALA_SERVICE_NOT_INCLUDED_IN_PLAN', message: 'El Servicio no está incluido en el Plan de la Persona.' });
    }
    const durationMinutes = service?.durationMinutes ?? SALA_DEFAULT_DURATION_MINUTES;
    this.validateServiceDuration(durationMinutes);
    await this.validateWeeklySessions(tx, resolved.plan.id, input.personId, day);
    const startTime = this.time(input.startTime);
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
    const clock = Object.fromEntries(parts.map(part => [part.type, part.value]));
    if (input.date === this.todayOperational(now) && this.minutes(startTime) < Number(clock.hour) * 60 + Number(clock.minute)) {
      throw new BadRequestException({ code: 'SALA_SPONTANEOUS_TIME_PASSED', message: 'Ese horario ya pasó. Elegí un horario actual o posterior.' });
    }
    const start = this.minutes(startTime);
    const cancelledFixed = new Set((await tx.salaOccurrence.findMany({ where: { personId: input.personId, date: day, status: SalaOccurrenceStatus.CANCELLED, fixedSalaBookingId: { not: null } }, select: { fixedSalaBookingId: true } })).map((item) => item.fixedSalaBookingId));
    const planned = [...fixed.filter((item) => !cancelledFixed.has(item.id)), ...oneOff];
    const overlapsExisting = [...planned, ...existing.filter((item) => item.origin === SalaOccurrenceOrigin.SPONTANEOUS)].some((item) => this.overlaps(start, durationMinutes, this.minutes(item.startTime ?? item.scheduleSlot.startTime), item.serviceDurationMinutes ?? item.serviceType?.durationMinutes ?? SALA_DEFAULT_DURATION_MINUTES));
    if (overlapsExisting) throw new ConflictException({ code: 'SALA_OCCURRENCE_DUPLICATE', message: 'La Persona ya tiene una presencia registrada para este horario.' });
    if (start % 15 !== 0 || start < this.minutes(slot.startTime) || start + durationMinutes > this.minutes(slot.startTime) + slot.durationMinutes) throw new ConflictException({ code: 'SALA_REQUIRED_SLOTS_UNAVAILABLE', message: 'El Servicio no entra completo en el horario seleccionado.' });
    const exception = await tx.salaScheduleException.findUnique({ where: { scheduleSlotId_date: { scheduleSlotId: slot.id, date: day } } });
    if (exception?.type === SalaScheduleExceptionType.CLOSURE) throw new ConflictException({ code: 'SALA_SCHEDULE_CLOSED', message: 'El horario está cerrado para esa fecha.' });
    const states = (await this.availability(input.date, tx)).filter((state) => state.scheduleSlotId === slot.id && this.parseMinutes(state.startTime) >= start && this.parseMinutes(state.startTime) < start + durationMinutes);
    const requiredSlots = durationMinutes / 15;
    if (states.length !== requiredSlots) throw new ConflictException({ code: 'SALA_REQUIRED_SLOTS_UNAVAILABLE', message: 'El Servicio no entra completo en el horario seleccionado.' });
    const fullSlots = states.filter((state) => state.reserved >= state.capacity).length;
    if (fullSlots && input.confirmOverbooking !== true) throw new ConflictException({ code: 'SALA_CAPACITY_EXCEEDED_CONFIRMATION_REQUIRED', message: 'Confirmá la incorporación en sobrecupo.', details: { fullSlots, requiredSlots } });
    return tx.salaOccurrence.create({ data: { personId: input.personId, scheduleSlotId: slot.id, date: day, startTime, serviceTypeId: service?.id ?? null, serviceDurationMinutes: durationMinutes, origin: SalaOccurrenceOrigin.SPONTANEOUS, status: SalaOccurrenceStatus.ATTENDED, createdBy: actorId, lastModifiedBy: actorId }, include: { person: { select: { id: true, firstName: true, lastName: true, dni: true } } } });
  }
  async commandOccurrence(input: OccurrenceReferenceDto & { status: SalaOccurrenceStatus; origin?: SalaOccurrenceOrigin }, actorId: string) {
    const day = this.date(input.date);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM sala_schedule_slots WHERE id = ${input.scheduleSlotId}::uuid FOR UPDATE`;
      const [slot, person, occurrences, fixedBookings, reservations] = await Promise.all([
        tx.salaScheduleSlot.findFirst({ where: { id: input.scheduleSlotId, weekday: this.weekday(day), startsAt: { lte: day }, OR: [{ endedAt: null }, { endedAt: { gte: day } }] } }),
        tx.person.findUnique({ where: { id: input.personId }, select: { id: true } }),
        tx.salaOccurrence.findMany({ where: { personId: input.personId, scheduleSlotId: input.scheduleSlotId, date: day } }),
        tx.fixedSalaBooking.findMany({ where: { personId: input.personId, scheduleSlotId: input.scheduleSlotId, startDate: { lte: day }, OR: [{ endDate: null }, { endDate: { gte: day } }] } }),
        tx.oneOffReservation.findMany({ where: { personId: input.personId, scheduleSlotId: input.scheduleSlotId, date: day } }),
      ]);
      if (!slot) throw new NotFoundException({ code: 'SALA_OCCURRENCE_SLOT_INVALID', message: 'Schedule occurrence not found' });
      if (!person) throw new NotFoundException({ code: 'PERSON_NOT_FOUND', message: 'Person not found' });
      const participation = await this.spontaneousParticipation(tx, input.personId, input.date);
      this.assertInPersonBooking(participation?.plan.isOnline ?? false);
      if (!participation && await tx.onlineStudent.findFirst({
        where: { personId: input.personId }, select: { id: true },
      })) this.assertInPersonBooking(true);
      const candidateStarts = [...fixedBookings.map((item) => this.formatMinutes(this.minutes(item.startTime ?? slot.startTime))), ...reservations.map((item) => this.formatMinutes(this.minutes(item.startTime ?? slot.startTime))), ...occurrences.filter((item) => item.origin === SalaOccurrenceOrigin.SPONTANEOUS).map((item) => this.formatMinutes(this.minutes(item.startTime ?? slot.startTime)))];
      if (!input.startTime && !input.sourceId && new Set(candidateStarts).size > 1) throw new ConflictException({ code: 'SALA_OCCURRENCE_AMBIGUOUS', message: 'Indicá el horario de la actividad que querés corregir.' });
      const startTime = input.startTime ?? candidateStarts[0];
      const matchingFixed = fixedBookings.filter((item) => this.formatMinutes(this.minutes(item.startTime ?? slot.startTime)) === startTime);
      const matchingOneOff = reservations.filter((item) => this.formatMinutes(this.minutes(item.startTime ?? slot.startTime)) === startTime);
      if (!input.sourceId && matchingFixed.length + matchingOneOff.length > 1) throw new ConflictException({ code: 'SALA_OCCURRENCE_AMBIGUOUS', message: 'Indicá la actividad que querés corregir.' });
      const fixed = input.sourceId ? fixedBookings.find((item) => item.id === input.sourceId) : matchingFixed[0];
      const oneOff = input.sourceId ? reservations.find((item) => item.id === input.sourceId) : matchingOneOff[0];
      if (fixed && oneOff) throw new ConflictException({ code: 'SALA_OCCURRENCE_AMBIGUOUS', message: 'Existen dos actividades en ese horario.' });
      const existing = occurrences.find((item) => (fixed && item.fixedSalaBookingId === fixed.id) || (oneOff && item.oneOffReservationId === oneOff.id) || item.origin === SalaOccurrenceOrigin.SPONTANEOUS && (input.sourceId ? item.id === input.sourceId : this.formatMinutes(this.minutes(item.startTime ?? slot.startTime)) === startTime));
      if (!existing && !fixed && !oneOff && input.origin !== SalaOccurrenceOrigin.SPONTANEOUS) throw new NotFoundException({ code: 'SALA_OCCURRENCE_NOT_FOUND', message: 'Operational occurrence not found' });
      if (input.origin === SalaOccurrenceOrigin.SPONTANEOUS && (existing || fixed || oneOff)) throw new ConflictException({ code: 'SALA_OCCURRENCE_DUPLICATE', message: 'Person already has an operational presence for this schedule' });
      const origin = existing?.origin ?? (oneOff ? SalaOccurrenceOrigin.ONE_OFF : fixed ? SalaOccurrenceOrigin.FIXED : SalaOccurrenceOrigin.SPONTANEOUS);
      const occurrence = existing ? await tx.salaOccurrence.update({ where: { id: existing.id }, data: { status: input.status, lastModifiedBy: actorId } }) : await tx.salaOccurrence.create({ data: { personId: input.personId, scheduleSlotId: input.scheduleSlotId, date: day, startTime: fixed?.startTime ?? oneOff?.startTime ?? (startTime ? this.time(startTime) : slot.startTime), origin, status: input.status, fixedSalaBookingId: fixed?.id ?? null, oneOffReservationId: oneOff?.id ?? null, serviceTypeId: fixed?.serviceTypeId ?? oneOff?.serviceTypeId ?? null, serviceDurationMinutes: fixed?.serviceDurationMinutes ?? oneOff?.serviceDurationMinutes ?? null, createdBy: actorId, lastModifiedBy: actorId } });
      return tx.salaOccurrence.findUniqueOrThrow({ where: { id: occurrence.id }, include: { person: { select: { id: true, firstName: true, lastName: true, dni: true } } } });
    });
  }
  private time(value: string): Date { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new BadRequestException({ code: 'SALA_SCHEDULE_TIME_INVALID', message: 'Time must use HH:mm' }); const [hour, minute] = value.split(':').map(Number); return new Date(Date.UTC(1970, 0, 1, hour, minute)); }
  private date(value: string): Date { return new Date(`${value}T00:00:00.000Z`); }
  private weekday(value: Date): SalaWeekday { return ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'][value.getUTCDay()] as SalaWeekday; }
  private todayOperational(now = new Date()): string { const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now); const values = Object.fromEntries(parts.map((part) => [part.type, part.value])); return `${values.year}-${values.month}-${values.day}`; }
  private positiveMoney(value: string, code: string): Prisma.Decimal { if (!/^\d+$/.test(value)) throw new BadRequestException({ code, message: 'Amount must be a positive whole ARS value' }); const amount = new Prisma.Decimal(value); if (!amount.greaterThan(0)) throw new BadRequestException({ code, message: 'Amount must be positive' }); return amount; }
  private signedMoney(value: string, code: string): Prisma.Decimal { if (!/^-?\d+$/.test(value)) throw new BadRequestException({ code, message: 'Amount must be a non-zero whole ARS value' }); const amount = new Prisma.Decimal(value); if (amount.isZero()) throw new BadRequestException({ code, message: 'Amount must be non-zero' }); return amount; }
  private requiredReason(value: string): string { const reason = value.trim(); if (!reason) throw new BadRequestException({ code: 'FINANCIAL_REASON_REQUIRED', message: 'Reason is required' }); return reason; }

  private async validateSalaAllocations(tx: Prisma.TransactionClient, personId: string, paymentAmount: Prisma.Decimal, allocations: Array<{ chargeId: string; amount: string; operationId: string }>): Promise<void> {
    if (new Set(allocations.map((allocation) => allocation.operationId)).size !== allocations.length) throw new BadRequestException({ code: 'SALA_PAYMENT_ALLOCATION_OPERATION_DUPLICATE', message: 'Allocation operation ids must be unique' });
    const requested = allocations.map((allocation) => ({ ...allocation, value: this.positiveMoney(allocation.amount, 'SALA_PAYMENT_ALLOCATION_AMOUNT_INVALID') }));
    const requestedTotal = requested.reduce((total, allocation) => total.plus(allocation.value), new Prisma.Decimal(0));
    if (requestedTotal.greaterThan(paymentAmount)) throw new BadRequestException({ code: 'SALA_PAYMENT_OVERALLOCATED', message: 'Allocations cannot exceed payment amount' });
    const chargeIds = [...new Set(requested.map((allocation) => allocation.chargeId))];
    if (!chargeIds.length) return;
    await tx.$queryRaw`SELECT id FROM sala_charges WHERE id IN (${Prisma.join(chargeIds)}::uuid) ORDER BY id FOR UPDATE`;
    const charges = await tx.salaCharge.findMany({ where: { id: { in: chargeIds } }, include: { adjustments: true, allocations: { where: { payment: { reversal: null } } } } });
    if (charges.length !== chargeIds.length || charges.some((charge) => charge.personId !== personId)) throw new BadRequestException({ code: 'SALA_PAYMENT_CHARGE_MISMATCH', message: 'Every charge must belong to the payment person' });
    for (const charge of charges) {
      const due = charge.adjustments.reduce((total, adjustment) => total.plus(adjustment.amount), charge.amount).minus(charge.allocations.reduce((total, allocation) => total.plus(allocation.amount), new Prisma.Decimal(0)));
      const value = requested.filter((allocation) => allocation.chargeId === charge.id).reduce((total, allocation) => total.plus(allocation.value), new Prisma.Decimal(0));
      if (value.greaterThan(Prisma.Decimal.max(due, 0))) throw new ConflictException({ code: 'SALA_CHARGE_OVERALLOCATED', message: 'Allocation exceeds charge outstanding amount' });
    }
  }
  private optionalText(value: string | null | undefined): string | null { const normalized = value?.trim(); return normalized ? normalized : null; }
  private normalizeName(value: string): string { return value.trim().normalize('NFKC').toLocaleLowerCase('es-AR'); }
  private async assertPlanServicesAvailable(tx: Prisma.TransactionClient, serviceTypeIds: string[]): Promise<void> {
    const count = await tx.salaServiceType.count({ where: { id: { in: serviceTypeIds }, isSelectable: true } });
    if (count !== serviceTypeIds.length) {
      throw new BadRequestException({ code: 'SALA_PLAN_SERVICE_INVALID', message: 'Plan services must exist and be selectable' });
    }
  }
  private mapPlanServices(plan: PlanWithServices) {
    return { ...plan, services: plan.services.map((link) => link.serviceType) };
  }
  private async assertPlanNameAvailable(name: string, excludingId?: string): Promise<void> { const plans = await this.prisma.salaPlan.findMany({ where: { isSelectable: true }, select: { id: true, name: true } }); if (plans.some((plan) => plan.id !== excludingId && this.normalizeName(plan.name) === this.normalizeName(name))) throw new ConflictException({ code: 'SALA_PLAN_DUPLICATE', message: 'A plan with this name already exists' }); }
  private validateServiceDuration(durationMinutes: number): void { if (durationMinutes <= 0 || durationMinutes % 15 !== 0) throw new BadRequestException({ code: 'SALA_SERVICE_DURATION_INVALID', message: 'Service duration must be a positive multiple of 15 minutes' }); }
  private validateWindow(startTime: Date, durationMinutes: number): void { if (this.minutes(startTime) % 15 !== 0 || durationMinutes <= 0 || durationMinutes % 15 !== 0) throw new BadRequestException({ code: 'SALA_SCHEDULE_GRID_INVALID', message: 'Opening windows must align to 15-minute slots' }); }
  private validateWeeklyWindows(windows: { weekday: SalaWeekday; start: Date; duration: number }[]): void {
    for (const window of windows) { this.validateWindow(window.start, window.duration); if (this.minutes(window.start) + window.duration > 24 * 60) throw new BadRequestException({ code: 'SALA_SCHEDULE_END_INVALID', message: 'Schedule must end before midnight' }); }
    for (const weekday of Object.values(SalaWeekday)) {
      const day = windows.filter((window) => window.weekday === weekday);
      for (let index = 0; index < day.length; index += 1) for (let other = index + 1; other < day.length; other += 1) if (this.overlaps(this.minutes(day[index]!.start), day[index]!.duration, this.minutes(day[other]!.start), day[other]!.duration)) throw new ConflictException({ code: 'SALA_SCHEDULE_OVERLAP', message: 'Schedule windows cannot overlap' });
    }
  }
  private async assertBookingDoesNotOverlap(tx: Prisma.TransactionClient, input: FixedBookingDto | OneOffReservationDto, day: Date, start: number, duration: number, excludingFixed?: { id: string }): Promise<void> {
    const isOneOff = !('startDate' in input);
    const upper = !isOneOff && input.endDate ? this.date(input.endDate) : undefined;
    const [fixed, oneOff, spontaneous, cancellations] = await Promise.all([
      tx.fixedSalaBooking.findMany({ where: { personId: input.personId, ...(excludingFixed ? { id: { not: excludingFixed.id } } : {}), scheduleSlot: { weekday: this.weekday(day) }, ...(upper || isOneOff ? { startDate: { lte: upper ?? day } } : {}), OR: [{ endDate: null }, { endDate: { gte: day } }] }, include: { scheduleSlot: true, serviceType: true } }),
      tx.oneOffReservation.findMany({ where: { personId: input.personId, cancelledAt: null, date: isOneOff ? day : { gte: day, ...(upper ? { lte: upper } : {}) } }, include: { scheduleSlot: true, serviceType: true } }),
      isOneOff ? tx.salaOccurrence.findMany({ where: { personId: input.personId, date: day, origin: SalaOccurrenceOrigin.SPONTANEOUS, status: SalaOccurrenceStatus.ATTENDED }, include: { scheduleSlot: true, serviceType: true } }) : Promise.resolve([]),
      isOneOff ? tx.salaOccurrence.findMany({ where: { personId: input.personId, date: day, status: SalaOccurrenceStatus.CANCELLED, fixedSalaBookingId: { not: null } }, select: { fixedSalaBookingId: true } }) : Promise.resolve([]),
    ]);
    const cancelledIds = new Set(cancellations.map((item) => item.fixedSalaBookingId));
    const existing = [...fixed.filter((item) => !cancelledIds.has(item.id)), ...oneOff.filter((item) => isOneOff || this.weekday(item.date) === this.weekday(day)), ...spontaneous];
    for (const item of existing) {
      const otherStart = this.minutes(item.startTime ?? item.scheduleSlot.startTime);
      const otherDuration = item.serviceDurationMinutes ?? item.serviceType?.durationMinutes ?? SALA_DEFAULT_DURATION_MINUTES;
      if (!this.overlaps(start, duration, otherStart, otherDuration)) continue;
      throw new ConflictException({ code: start === otherStart ? 'SALA_RESERVATION_DUPLICATE' : 'SALA_BOOKING_OVERLAP', message: 'Ya tenés una actividad reservada en ese horario. Elegí otro horario.' });
    }
  }
  private async validateFixedBookingLimit(
    tx: Prisma.TransactionClient, participation: { id: string; personId: string; planId: string },
    startDate: Date, endDate: Date | null, replacingId?: string,
  ): Promise<void> {
    const plan = await tx.salaPlan.findUniqueOrThrow({ where: { id: participation.planId }, select: { weeklySessions: true } });
    if (plan.weeklySessions === null) return;
    const existing = await tx.fixedSalaBooking.count({ where: {
      personId: participation.personId, salaParticipationId: participation.id,
      ...(replacingId ? { id: { not: replacingId } } : {}),
      ...(endDate ? { startDate: { lte: endDate } } : {}),
      OR: [{ endDate: null }, { endDate: { gt: startDate } }],
    } });
    if (existing + 1 > plan.weeklySessions) throw new ConflictException({
      code: 'SALA_FIXED_BOOKING_LIMIT_EXCEEDED',
      message: 'El alumno ya tiene asignada la cantidad máxima de turnos fijos permitida por su Plan.',
    });
  }

  private replacementWeek(day: Date): { start: Date; end: Date } {
    const start = new Date(day);
    start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 6);
    return { start, end };
  }

  private async portalReplacementAllowanceForWeek(client: Prisma.TransactionClient | PrismaService, personId: string, day: Date): Promise<number> {
    const { start, end } = this.replacementWeek(day);
    const date = { gte: start, lte: end };
    const [cancelled, used] = await Promise.all([
      client.salaOccurrence.count({ where: {
        personId, date, origin: SalaOccurrenceOrigin.FIXED, status: SalaOccurrenceStatus.CANCELLED,
        fixedSalaBookingId: { not: null }, cancelledForNonPaymentAt: null, lastModifiedBy: null,
      } }),
      client.oneOffReservation.count({ where: {
        personId, date, cancelledAt: null, occurrences: { none: { status: SalaOccurrenceStatus.CANCELLED } },
      } }),
    ]);
    return Math.max(0, cancelled - used);
  }

  private async assertPortalReplacementAvailable(tx: Prisma.TransactionClient, personId: string, day: Date): Promise<void> {
    if (await this.portalReplacementAllowanceForWeek(tx, personId, day) < 1) throw new ForbiddenException({
      code: 'PORTAL_SALA_REPLACEMENT_REQUIRED',
      message: 'Para reservar otro horario primero cancelá una fecha de uno de tus turnos fijos de esta semana.',
    });
  }

  async listPortalReplacementWeeks(personId: string, today: string): Promise<Array<{ weekStart: string; weekEnd: string; available: number }>> {
    const first = this.replacementWeek(this.date(today)).start;
    const horizon = this.date(today);
    horizon.setUTCDate(horizon.getUTCDate() + 30);
    const weeks: Array<{ weekStart: string; weekEnd: string; available: number }> = [];
    for (const day = new Date(first); day <= horizon; day.setUTCDate(day.getUTCDate() + 7)) {
      const available = await this.portalReplacementAllowanceForWeek(this.prisma, personId, day);
      if (available > 0) {
        const { start, end } = this.replacementWeek(day);
        weeks.push({ weekStart: start.toISOString().slice(0, 10), weekEnd: end.toISOString().slice(0, 10), available });
      }
    }
    return weeks;
  }

  private async validateWeeklySessions(
    tx: Prisma.TransactionClient, planId: string, personId: string, day: Date,
    recurrence?: { startDate: Date; endDate: Date | null; weekday: SalaWeekday }, replacingId?: string,
  ): Promise<void> {
    const plan = await tx.salaPlan.findUniqueOrThrow({ where: { id: planId }, select: { weeklySessions: true } });
    if (plan.weeklySessions === null) return;
    const [fixed, reservations, occurrences] = await Promise.all([
      tx.fixedSalaBooking.findMany({ where: { personId }, include: { scheduleSlot: true } }),
      tx.oneOffReservation.findMany({ where: { personId } }),
      tx.salaOccurrence.findMany({ where: { personId } }),
    ]);
    const monday = (date: Date): number => date.getTime() - ((date.getUTCDay() + 6) % 7) * 86400000;
    const weekLength = 7 * 86400000;
    const firstWeek = monday(day);
    const lastWeek = recurrence?.endDate ? monday(recurrence.endDate) : Infinity;
    const weeks = new Set<number>([firstWeek]);
    // A complete week after each boundary represents the stable recurrent pattern.
    // Concrete reservations and occurrence overrides are the remaining changes.
    if (recurrence) {
      const boundaries = [recurrence.startDate, ...(recurrence.endDate ? [recurrence.endDate] : []),
        ...fixed.flatMap(item => [item.startDate, item.scheduleSlot.startsAt,
          ...(item.endDate ? [item.endDate] : []), ...(item.scheduleSlot.endedAt ? [item.scheduleSlot.endedAt] : [])]),
        ...reservations.map(item => item.date), ...occurrences.map(item => item.date)];
      for (const boundary of boundaries) {
        weeks.add(monday(boundary));
        weeks.add(monday(boundary) + weekLength);
      }
      weeks.add(firstWeek + weekLength);
    }
    const historic = (status: SalaOccurrenceStatus): boolean => status === SalaOccurrenceStatus.ATTENDED || status === SalaOccurrenceStatus.ABSENT;
    for (const week of weeks) {
      if (week < firstWeek || week > lastWeek) continue;
      const consumed = new Set<string>();
      for (const occurrence of occurrences) {
        if (monday(occurrence.date) !== week || occurrence.status === SalaOccurrenceStatus.CANCELLED) continue;
        if (occurrence.fixedSalaBookingId === replacingId && occurrence.date >= recurrence!.startDate) continue;
        if (occurrence.oneOffReservationId && !historic(occurrence.status) && reservations.find(item => item.id === occurrence.oneOffReservationId)?.cancelledAt) continue;
        consumed.add(occurrence.fixedSalaBookingId ? `fixed:${occurrence.fixedSalaBookingId}:${occurrence.date.getTime()}` : occurrence.oneOffReservationId ? `reservation:${occurrence.oneOffReservationId}` : `occurrence:${occurrence.id}`);
      }
      for (const booking of fixed) {
        const date = this.nextWeekday(new Date(week), booking.scheduleSlot.weekday);
        if (date < booking.startDate || (booking.endDate && date > booking.endDate) || date < booking.scheduleSlot.startsAt || (booking.scheduleSlot.endedAt && date > booking.scheduleSlot.endedAt)) continue;
        if (booking.id === replacingId && date >= recurrence!.startDate) continue;
        const occurrence = occurrences.find(item => item.fixedSalaBookingId === booking.id && item.date.getTime() === date.getTime());
        if (occurrence?.status === SalaOccurrenceStatus.CANCELLED) continue;
        consumed.add(`fixed:${booking.id}:${date.getTime()}`);
      }
      for (const reservation of reservations) {
        if (monday(reservation.date) !== week || reservation.cancelledAt) continue;
        const occurrence = occurrences.find(item => item.oneOffReservationId === reservation.id);
        if (occurrence?.status === SalaOccurrenceStatus.CANCELLED) continue;
        consumed.add(`reservation:${reservation.id}`);
      }
      const candidateDate = recurrence ? this.nextWeekday(new Date(week), recurrence.weekday) : day;
      if (recurrence && (candidateDate < recurrence.startDate || (recurrence.endDate && candidateDate > recurrence.endDate))) continue;
      if (consumed.size + 1 > plan.weeklySessions) throw new ConflictException({
        code: 'SALA_WEEKLY_LIMIT_EXCEEDED',
        message: 'Alcanzaste el límite de sesiones de tu plan para esta semana. Cancelá una reserva futura si necesitás cambiar de horario.',
      });
    }
  }
  private async validateBooking(tx: Prisma.TransactionClient, input: FixedBookingDto | OneOffReservationDto, date: string, excludingFixed?: { id: string; startDate?: Date; endDate?: Date | null }, requirePortalReplacement = false): Promise<{ startTime: Date; durationMinutes: number }> {
    await this.lockParticipations(tx, [input.salaParticipationId]);
    const requestedDay = this.date(date);
    await tx.$queryRaw`SELECT id FROM sala_schedule_slots WHERE id = ${input.scheduleSlotId}::uuid FOR UPDATE`;
    const [participation, window, service] = await Promise.all([
      tx.salaParticipation.findFirst({ where: { id: input.salaParticipationId, personId: input.personId, endDate: null }, include: { plan: { select: { isOnline: true } } } }),
      tx.salaScheduleSlot.findFirst({ where: { id: input.scheduleSlotId, isActive: true } }),
      input.serviceTypeId ? tx.salaServiceType.findFirst({ where: { id: input.serviceTypeId, isSelectable: true } }) : Promise.resolve(null),
    ]);
    if (!participation) throw new BadRequestException({ code: 'SALA_PARTICIPATION_REQUIRED', message: 'An active Sala participation is required' });
    this.assertInPersonBooking(participation.plan.isOnline);
    if (!window) throw new NotFoundException({ code: 'SALA_SCHEDULE_NOT_FOUND', message: 'Opening window not found for this date' });
    const day = 'startDate' in input ? this.nextWeekday(requestedDay, window.weekday) : requestedDay;
    if (!('startDate' in input) && this.weekday(day) !== window.weekday) throw new NotFoundException({ code: 'SALA_SCHEDULE_NOT_FOUND', message: 'Opening window not found for this date' });
    if (window.startsAt > day || (window.endedAt && window.endedAt < day)) throw new NotFoundException({ code: 'SALA_SCHEDULE_NOT_FOUND', message: 'Opening window not active for this date' });
    const exception = await tx.salaScheduleException.findUnique({ where: { scheduleSlotId_date: { scheduleSlotId: window.id, date: day } } });
    if (input.serviceTypeId && !service) throw new BadRequestException({ code: 'SALA_SERVICE_TYPE_INVALID', message: 'Service is not selectable' });
    if (input.serviceTypeId) {
      const planService = await tx.salaPlanService.findUnique({
        where: { planId_serviceTypeId: { planId: participation.planId, serviceTypeId: input.serviceTypeId } },
        select: { planId: true },
      });
      if (!planService) throw new BadRequestException({
        code: 'SALA_SERVICE_NOT_INCLUDED_IN_PLAN',
        message: 'El servicio no está incluido en el Plan actual de la Persona.',
      });
    }
    const durationMinutes = service?.durationMinutes ?? SALA_DEFAULT_DURATION_MINUTES;
    this.validateServiceDuration(durationMinutes);
    const resolvedStartTime = this.time(input.startTime ?? this.formatMinutes(this.minutes(window.startTime)));
    const start = this.minutes(resolvedStartTime);
    const windowStart = this.minutes(window.startTime);
    const end = start + durationMinutes;
    if (start % 60 !== 0 || start < windowStart || end > windowStart + window.durationMinutes) throw new ConflictException({ code: 'SALA_REQUIRED_SLOTS_UNAVAILABLE', message: 'The service does not fit completely within the opening window' });
    if (exception?.type === SalaScheduleExceptionType.CLOSURE) throw new ConflictException({ code: 'SALA_SCHEDULE_CLOSED', message: 'Schedule is closed' });
    const validationDate = day.toISOString().slice(0, 10);
    await this.reconcileUnpaidFixed(validationDate, tx);
    if ('startDate' in input) {
      const endDate = input.endDate === undefined && excludingFixed?.startDate?.getTime() === requestedDay.getTime() ? excludingFixed.endDate ?? null : input.endDate ? this.date(input.endDate) : null;
      await this.validateFixedBookingLimit(tx, participation, requestedDay, endDate, excludingFixed?.id);
    } else {
      if (requirePortalReplacement) await this.assertPortalReplacementAvailable(tx, input.personId, day);
      await this.validateWeeklySessions(tx, participation.planId, input.personId, day);
    }
    await this.assertBookingDoesNotOverlap(tx, input, day, start, durationMinutes, excludingFixed);
    const states = (await this.availability(validationDate, tx, excludingFixed?.id)).filter((state) => state.scheduleSlotId === window.id && this.parseMinutes(state.startTime) >= start && this.parseMinutes(state.startTime) < end);
    const requiredSlots = durationMinutes / 15;
    if (states.length !== requiredSlots) throw new ConflictException({ code: 'SALA_REQUIRED_SLOTS_UNAVAILABLE', message: 'Not all required consecutive slots exist' });
    const fullSlots = states.filter((state) => state.reserved >= state.capacity);
    if (fullSlots.length > 0 && !input.confirmOverbooking) throw new ConflictException({ code: 'SALA_CAPACITY_EXCEEDED_CONFIRMATION_REQUIRED', message: `Explicit overbooking confirmation is required for ${fullSlots.length} of ${requiredSlots} slots`, details: { fullSlots: fullSlots.length, requiredSlots } });
    if ('startDate' in input && !input.confirmOverbooking) {
      const through = input.endDate ? this.date(input.endDate) : undefined;
      const [reservations, overrides] = await Promise.all([
        tx.oneOffReservation.findMany({ where: { scheduleSlotId: window.id, cancelledAt: null, date: { gt: day, ...(through ? { lte: through } : {}) } }, select: { date: true } }),
        tx.salaScheduleException.findMany({ where: { scheduleSlotId: window.id, type: SalaScheduleExceptionType.CAPACITY_OVERRIDE, date: { gt: day, ...(through ? { lte: through } : {}) } }, select: { date: true } }),
      ]);
      const laterDates = [...new Set([...reservations, ...overrides].map((item) => item.date.toISOString().slice(0, 10)))];
      for (const laterDate of laterDates) {
        if (this.weekday(this.date(laterDate)) !== window.weekday) continue;
        const later = (await this.availability(laterDate, tx, excludingFixed?.id)).filter((state) => state.scheduleSlotId === window.id && this.parseMinutes(state.startTime) >= start && this.parseMinutes(state.startTime) < end);
        const occupied = later.filter((state) => state.reserved >= state.capacity);
        if (occupied.length) throw new ConflictException({ code: 'SALA_CAPACITY_EXCEEDED_CONFIRMATION_REQUIRED', message: 'El Turno fijo supera la capacidad en una de sus ocurrencias.', details: { date: laterDate, fullSlots: occupied.length, requiredSlots } });
      }
    }
    return { startTime: resolvedStartTime, durationMinutes };
  }
  private validateRoutine(input: { days: RoutineDayDto[] }): void {
    for (const day of input.days) {
      let currentBlock = 0;
      let blockSeries: string | null = null;
      const grouped = day.exercises.some(exercise => (exercise.blockPosition ?? 0) > 0);
      let trainingStarted = false;
      for (const exercise of day.exercises) {
        if (this.optionalText(exercise.repetitions) && this.optionalText(exercise.duration)) throw new BadRequestException({ code: 'SALA_ROUTINE_REPETITIONS_DURATION_EXCLUSIVE', message: 'Repetitions and duration are alternatives' });
        const position = exercise.blockPosition;
        if (position === 0 && !trainingStarted) continue;
        trainingStarted = true;
        if (!grouped && position == null) continue;
        const series = this.optionalText(exercise.series);
        if (!series || !/^[0-9]+$/.test(series) || BigInt(series) < 1n || position == null || !Number.isInteger(position) || position < 1 || (position !== currentBlock && position !== currentBlock + 1) || (position === currentBlock && series !== blockSeries)) {
          throw new BadRequestException({ code: 'SALA_ROUTINE_BLOCKS_INVALID', message: 'La organización de bloques de la rutina es inválida. Revisá el orden y las series de los ejercicios.' });
        }
        if (position !== currentBlock) { currentBlock = position; blockSeries = series; }
      }
    }
  }
  private minutes(value: Date): number { return value.getUTCHours() * 60 + value.getUTCMinutes(); }
  private parseMinutes(value: string): number { const [hours, minutes] = value.split(':').map(Number); return (hours ?? 0) * 60 + (minutes ?? 0); }
  private formatMinutes(value: number): string { return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`; }
  private nextWeekday(value: Date, weekday: SalaWeekday): Date { const result = new Date(value); const target = ['SUNDAY','MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY'].indexOf(weekday); result.setUTCDate(result.getUTCDate() + (target - result.getUTCDay() + 7) % 7); return result; }
  private overlaps(a: number, ad: number, b: number, bd: number): boolean { return a < b + bd && b < a + ad; }
}

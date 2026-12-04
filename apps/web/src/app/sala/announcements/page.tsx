'use client';

import React, { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createSalaAnnouncement, listSalaAnnouncements, updateSalaAnnouncement, withdrawSalaAnnouncement,
  type SalaAnnouncementDto, type SalaAnnouncementResponseDto,
} from '@athleta/api-client';
import { Button } from '@athleta/ui';
import { CalendarDays, Check, ChevronDown, Clock, Ellipsis, Megaphone, Pencil, Plus } from 'lucide-react';
import { currentSession } from '../../../features/auth/auth';
import { WorkspaceShell } from '../../../features/auth/workspace-shell';
import { AnnouncementParticipants } from '../../../features/sala/announcement-participants';
import { AnnouncementForm } from '../../../features/sala/announcement-form';
import { formatOperationalDate } from '../../../lib/operational-date';

const announcementsKey = ['sala', 'announcements'];
const credentials = { credentials: 'include' } as const;
const statusLabels = { ACTIVE: 'Vigente', EXPIRED: 'Vencida', WITHDRAWN: 'Retirada' };
const statusColors = {
  ACTIVE: 'bg-[var(--success-bg)] text-[var(--success-text)]',
  EXPIRED: 'bg-[var(--warning-bg)] text-[var(--warning-text)]',
  WITHDRAWN: 'bg-surface-muted text-muted-foreground',
};
const publicationDate = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', year: 'numeric',
});

type Announcement = SalaAnnouncementResponseDto;
type Action = { kind: 'create'; input: SalaAnnouncementDto }
  | { kind: 'edit'; id: string; input: SalaAnnouncementDto }
  | { kind: 'withdraw'; id: string };

const successMessages = {
  create: 'Publicación creada correctamente.',
  edit: 'Publicación actualizada correctamente.',
  withdraw: 'Publicación retirada correctamente.',
};
const errorMessages: Record<string, string> = {
  SALA_ANNOUNCEMENT_READ_ONLY: 'Solo se pueden modificar publicaciones vigentes.',
  SALA_ANNOUNCEMENT_NOT_FOUND: 'No encontramos la publicación.',
  SALA_ANNOUNCEMENT_EXPIRY_PAST: 'La fecha de vencimiento no puede ser anterior a hoy.',
  SALA_ANNOUNCEMENT_HAS_RESPONSES: 'No podés desactivar la confirmación de participación porque esta publicación ya tiene respuestas registradas.',
  SALA_ANNOUNCEMENT_EVENT_DATE_REQUIRED: 'Ingresá una fecha para indicar la hora del evento.',
};

export default function SalaAnnouncementsPage(): React.JSX.Element {
  const session = useQuery({ queryKey: ['auth', 'session'], queryFn: currentSession, retry: false });
  const canManage = session.data?.permissions.includes('SALA_AGENDA_MANAGE') ?? false;

  return <WorkspaceShell active="sala-announcements">
    {canManage && session.data ? <AnnouncementsPanel csrfToken={session.data.csrfToken} /> :
      <div className="mx-auto max-w-5xl">
        <h1 className="text-2xl font-semibold">Eventos y anuncios</h1>
        <p className="mt-2 text-sm text-muted-foreground">{session.isPending ? 'Cargando sesión…' : 'No tenés permiso para gestionar eventos y anuncios.'}</p>
      </div>}
  </WorkspaceShell>;
}

function AnnouncementsPanel({ csrfToken }: { csrfToken: string }) {
  const queryClient = useQueryClient();
  const [view, setView] = useState<'active' | 'history'>('active');
  const [draft, setDraft] = useState<Announcement | 'new' | null>(null);
  const [toWithdraw, setToWithdraw] = useState<Announcement | null>(null);
  const [participantId, setParticipantId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const submitting = useRef(false);
  const announcements = useQuery({
    queryKey: announcementsKey,
    queryFn: async ({ signal }) => {
      const response = await listSalaAnnouncements({ ...credentials, signal });
      if (response.status !== 200) throw new Error('No pudimos cargar las publicaciones.');
      return response.data.data;
    },
    retry: false,
  });
  const mutation = useMutation({
    mutationFn: async (action: Action) => {
      const options = { ...credentials, headers: { 'x-csrf-token': csrfToken } };
      const response = action.kind === 'create' ? await createSalaAnnouncement(action.input, options)
        : action.kind === 'edit' ? await updateSalaAnnouncement(action.id, action.input, options)
        : await withdrawSalaAnnouncement(action.id, options);
      if (response.status !== (action.kind === 'create' ? 201 : 200)) {
        const error = response.data as unknown as { code?: string } | null;
        throw new Error(errorMessages[error?.code ?? ''] ?? 'Intentá nuevamente.');
      }
    },
    onSuccess: async (_data, { kind }) => {
      await queryClient.invalidateQueries({ queryKey: announcementsKey });
      setDraft(null);
      setToWithdraw(null);
      setView('active');
      setFeedback(successMessages[kind]);
    },
  });

  async function submit(action: Action) {
    if (submitting.current) return;
    submitting.current = true;
    try {
      await mutation.mutateAsync(action);
    } catch {
      // The form or confirmation displays the mutation error and keeps the entered values.
    } finally {
      submitting.current = false;
    }
  }

  function openForm(announcement: Announcement | 'new') {
    mutation.reset();
    setFeedback('');
    setDraft(announcement);
  }

  const busy = draft !== null || toWithdraw !== null;
  const visible = announcements.data?.filter(item => (item.status === 'ACTIVE') === (view === 'active')) ?? [];

  return <div className="mx-auto max-w-5xl space-y-5">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold">Eventos y anuncios</h1>
        <p className="mt-1 text-sm text-muted-foreground">Publicá eventos y novedades para los alumnos presenciales de Athleta.</p>
      </div>
      <Button variant="primary" disabled={busy} onClick={() => openForm('new')}>
        <Plus size={16} aria-hidden="true" /> Nueva publicación
      </Button>
    </header>

    {feedback && <p role="status" className="rounded-md bg-[var(--success-bg)] px-3 py-2 text-sm text-[var(--success-text)]">{feedback}</p>}
    {draft && <AnnouncementForm
      key={draft === 'new' ? draft : draft.id}
      announcement={draft === 'new' ? undefined : draft}
      pending={mutation.isPending}
      error={mutation.error ? `No pudimos guardar la publicación. ${mutation.error.message}` : undefined}
      onCancel={() => { setDraft(null); mutation.reset(); }}
      onSave={input => submit(draft === 'new' ? { kind: 'create', input } : { kind: 'edit', id: draft.id, input })}
    />}

    {toWithdraw && <section aria-labelledby="withdraw-heading" className="space-y-2 rounded-lg border border-border bg-white p-4">
      <h2 id="withdraw-heading" className="break-words font-semibold">{toWithdraw.title}</h2>
      <p className="text-sm">¿Querés retirar esta publicación? Dejará de estar disponible para los alumnos.</p>
      {mutation.error && <p role="alert" className="text-sm text-[var(--error-text)]">No pudimos retirar la publicación. {mutation.error.message}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={mutation.isPending} onClick={() => { setToWithdraw(null); mutation.reset(); }}>Cancelar</Button>
        <Button variant="primary" disabled={mutation.isPending} onClick={() => void submit({ kind: 'withdraw', id: toWithdraw.id })}>
          {mutation.isPending ? 'Retirando…' : 'Confirmar retiro'}
        </Button>
      </div>
    </section>}

    <div role="group" aria-label="Vista de publicaciones" className="flex flex-wrap gap-2 border-b border-border pb-3">
      <Button variant={view === 'active' ? 'secondary' : 'ghost'} aria-pressed={view === 'active'} disabled={busy} onClick={() => { setView('active'); setParticipantId(null); }}>Vigentes</Button>
      <Button variant={view === 'history' ? 'secondary' : 'ghost'} aria-pressed={view === 'history'} disabled={busy} onClick={() => { setView('history'); setParticipantId(null); }}>Historial</Button>
    </div>

    {announcements.isPending ? <p role="status" className="text-sm text-muted-foreground">Cargando publicaciones…</p> :
      announcements.isError ? <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className="text-sm text-[var(--error-text)]">No pudimos cargar las publicaciones.</p>
        <Button variant="secondary" disabled={announcements.isFetching} onClick={() => void announcements.refetch()}>Reintentar</Button>
      </div> :
      visible.length === 0 ? <p className="rounded-lg border border-border bg-white p-5 text-sm text-muted-foreground">
        {view === 'active' ? 'Todavía no hay publicaciones vigentes.' : 'Todavía no hay publicaciones en el historial.'}
      </p> :
      <ul className="space-y-3">
        {visible.map(item => {
          const Icon = item.requiresParticipation ? CalendarDays : Megaphone;
          const expanded = participantId === item.id;
          const panelId = `participants-${item.id}`;
          return <li key={item.id}>
            <article className="min-w-0 rounded-xl border border-border bg-surface">
              <div className="@container space-y-4 p-4 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[color-mix(in_srgb,var(--primary)_30%,var(--surface))]">
                      <Icon size={16} aria-hidden="true" />
                    </span>
                    <span className="text-xs font-semibold tracking-wide text-muted-foreground">{item.requiresParticipation ? 'EVENTO' : 'AVISO'}</span>
                    <span className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium ${statusColors[item.status]}`}>
                      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
                      {statusLabels[item.status]}
                    </span>
                  </div>
                  {item.status === 'ACTIVE' && <div className="ml-auto flex flex-wrap gap-2">
                    <Button variant="secondary" className="px-3" disabled={busy} onClick={() => openForm(item)}>
                      <Pencil size={14} aria-hidden="true" /> Editar
                    </Button>
                    <AnnouncementActions disabled={busy} onWithdraw={() => { setFeedback(''); mutation.reset(); setToWithdraw(item); }} />
                  </div>}
                </div>
                <div className="space-y-1">
                  <h2 className="text-xl leading-tight font-semibold [overflow-wrap:anywhere] sm:text-2xl">{item.title}</h2>
                  <p className="text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{item.description}</p>
                </div>
                <dl className={`grid gap-2.5 @min-[25rem]:grid-cols-2 ${item.eventDate ? '@min-[25rem]:[&>div:last-child]:col-span-2 @min-[39rem]:grid-cols-3 @min-[39rem]:[&>div:last-child]:col-span-1' : ''}`}>
                  {item.eventDate && <AnnouncementMetadata icon={<CalendarDays size={16} />} label="Fecha del evento">
                    {formatOperationalDate(item.eventDate)}{item.eventTime && ` · ${item.eventTime} hs`}
                  </AnnouncementMetadata>}
                  <AnnouncementMetadata icon={<Clock size={16} />} label="Visible hasta">{formatOperationalDate(item.expiresOn)}</AnnouncementMetadata>
                  <AnnouncementMetadata icon={<Check size={16} />} label="Confirmación de participación">
                    {item.requiresParticipation ? 'Solicitada' : 'No solicitada'}
                  </AnnouncementMetadata>
                </dl>
                <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">Publicado el {publicationDate.format(new Date(item.createdAt))}{item.createdBy && ` por ${item.createdBy.firstName} ${item.createdBy.lastName}`}</p>
              </div>
              {item.requiresParticipation && (expanded ?
                <AnnouncementParticipants announcementId={item.id} panelId={panelId} onHide={() => setParticipantId(null)} /> :
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-[inherit] border-t border-border bg-surface-muted p-4 sm:px-6">
                  <h3 className="font-semibold">Respuestas de asistencia</h3>
                  <Button variant="secondary" aria-expanded={false} onClick={() => setParticipantId(item.id)}>
                    <ChevronDown size={16} aria-hidden="true" /> Ver participantes
                  </Button>
                </div>)}
            </article>
          </li>;
        })}
      </ul>}
  </div>;
}

function AnnouncementMetadata({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return <div className="flex min-w-0 items-center gap-2.5 rounded-lg bg-surface-muted px-3 py-2.5">
    <span className="shrink-0 text-muted-foreground" aria-hidden="true">{icon}</span>
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-semibold">{children}</dd>
    </div>
  </div>;
}

function AnnouncementActions({ disabled, onWithdraw }: { disabled: boolean; onWithdraw: () => void }) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const actionsId = useId();
  const triggerId = `${actionsId}-trigger`;

  useEffect(() => {
    if (!open || disabled) return;
    const closeOutside = (event: MouseEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      document.getElementById(triggerId)?.focus();
    };
    document.addEventListener('click', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('click', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open, disabled, triggerId]);

  return <div ref={container} className="relative" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <Button id={triggerId} variant="secondary" className="w-10 px-0" disabled={disabled}
      aria-label="Más acciones" aria-expanded={open && !disabled} aria-controls={actionsId}
      onClick={() => setOpen(value => !value)}>
      <Ellipsis size={17} aria-hidden="true" />
    </Button>
    <div id={actionsId} hidden={!open || disabled} className="absolute right-0 top-full z-10 mt-1 min-w-28 rounded-lg border border-border bg-surface p-1 shadow-sm">
      <Button variant="ghost" className="w-full justify-start px-3 text-[var(--error-text)] hover:text-[var(--error-text)]" onClick={() => { setOpen(false); onWithdraw(); }}>
        Retirar
      </Button>
    </div>
  </div>;
}

'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listSalaAnnouncementResponses } from '@athleta/api-client';
import { Button } from '@athleta/ui';
import { ChevronUp, RefreshCw } from 'lucide-react';

const groups = [
  { key: 'participants', count: 'participantsCount', label: 'Participan' },
  { key: 'nonParticipants', count: 'nonParticipantsCount', label: 'No participan' },
  { key: 'pending', count: 'pendingCount', label: 'Sin responder' },
] as const;
const responseDate = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires', dateStyle: 'short', timeStyle: 'short',
});

export function AnnouncementParticipants({ announcementId, panelId, onHide }: {
  announcementId: string;
  panelId: string;
  onHide: () => void;
}) {
  const [group, setGroup] = useState<typeof groups[number]['key']>('participants');
  const query = useQuery({
    queryKey: ['sala', 'announcements', announcementId, 'responses'],
    queryFn: async ({ signal }) => {
      const response = await listSalaAnnouncementResponses(announcementId, { credentials: 'include', signal });
      if (response.status !== 200) throw new Error('No pudimos cargar las respuestas.');
      return response.data.data;
    },
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
  const summary = query.data;
  const answered = summary ? summary.participantsCount + summary.nonParticipantsCount : 0;
  const showResponseDate = group !== 'pending';
  return <section id={panelId} aria-labelledby={`${panelId}-heading`} className="space-y-3 rounded-b-[inherit] border-t border-border bg-surface-muted p-4 sm:p-6">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 id={`${panelId}-heading`} className="text-base font-semibold sm:text-lg">Respuestas de asistencia</h3>
        {summary && <p className="mt-0.5 text-sm text-muted-foreground">
          {answered} de {summary.total} {summary.total === 1 ? 'alumno' : 'alumnos'} {answered === 1 ? 'respondió' : 'respondieron'}
        </p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {(summary || query.isError) && <Button variant="secondary" className="px-3" disabled={query.isFetching} onClick={() => void query.refetch()}>
          <RefreshCw size={14} aria-hidden="true" /> {query.isError ? 'Reintentar' : 'Actualizar respuestas'}
        </Button>}
        <Button variant="secondary" className="px-3" aria-expanded={true} aria-controls={panelId} onClick={onHide}>
          <ChevronUp size={16} aria-hidden="true" /> Ocultar participantes
        </Button>
      </div>
    </header>
    {query.isPending && <p role="status" className="text-sm text-muted-foreground">Cargando respuestas…</p>}
    {query.isError && <p role="alert" className="text-sm text-[var(--error-text)]">No pudimos cargar las respuestas.</p>}
    {summary && <>
      <div role="group" aria-label="Filtrar respuestas" className="flex flex-wrap gap-2">
        {groups.map(item => <Button key={item.key} variant="secondary"
          className="h-9 gap-1.5 px-2.5 text-xs font-medium aria-pressed:border-primary! aria-pressed:bg-[color-mix(in_srgb,var(--primary)_23%,var(--surface))] sm:text-sm"
          aria-label={`${item.label} (${summary[item.count]})`} aria-pressed={group === item.key}
          onClick={() => setGroup(item.key)}>
          {item.label}
          <span className={`rounded-full px-1.5 text-xs leading-5 tabular-nums ${group === item.key ? 'bg-primary' : 'bg-surface-muted'}`}>{summary[item.count]}</span>
        </Button>)}
      </div>
      <div className="overflow-hidden rounded-lg border border-border bg-surface">
        <table className="w-full table-fixed text-sm">
          <thead className="border-b border-border text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 text-left font-medium">Alumno</th>
              {showResponseDate && <th scope="col" className="w-[45%] px-3 py-2 text-right font-medium sm:w-48">Fecha de respuesta</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {summary[group].length ? summary[group].map(person => <tr key={person.personId}>
              <td className="px-3 py-2.5 font-medium [overflow-wrap:anywhere]">{person.firstName} {person.lastName}</td>
              {showResponseDate && <td className="px-3 py-2.5 text-right text-xs text-muted-foreground">
                {person.respondedAt ? <time dateTime={person.respondedAt}>{responseDate.format(new Date(person.respondedAt))}</time> : '—'}
              </td>}
            </tr>) : <tr>
              <td colSpan={showResponseDate ? 2 : 1} className="px-3 py-2.5 text-muted-foreground">No hay alumnos en este grupo.</td>
            </tr>}
          </tbody>
        </table>
      </div>
    </>}
  </section>;
}

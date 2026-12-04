'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listSalaAnnouncementResponses } from '@athleta/api-client';
import { Button } from '@athleta/ui';

const groups = [
  { key: 'participants', count: 'participantsCount', label: 'Participan' },
  { key: 'nonParticipants', count: 'nonParticipantsCount', label: 'No participan' },
  { key: 'pending', count: 'pendingCount', label: 'Sin responder' },
] as const;
const responseDate = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires', dateStyle: 'short', timeStyle: 'short',
});

export function AnnouncementParticipants({ announcementId, panelId }: { announcementId: string; panelId: string }) {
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
  return <section id={panelId} aria-label="Seguimiento de participación" className="space-y-3 border-t border-border pt-4">
    {query.isPending && <p role="status" className="text-sm text-muted-foreground">Cargando respuestas…</p>}
    {query.isError && <p role="alert" className="text-sm text-[var(--error-text)]">No pudimos cargar las respuestas.</p>}
    {(summary || query.isError) && <div className="flex flex-wrap items-center justify-between gap-2">
      {summary && <p className="text-sm font-medium">Total: {summary.total} alumnos</p>}
      <Button variant="ghost" disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isError ? 'Reintentar' : 'Actualizar respuestas'}</Button>
    </div>}
    {summary && <>
      <div role="group" aria-label="Filtrar respuestas" className="flex flex-wrap gap-2">
        {groups.map(item => <Button key={item.key} variant={group === item.key ? 'secondary' : 'ghost'}
          aria-pressed={group === item.key} onClick={() => setGroup(item.key)}>{item.label} ({summary[item.count]})</Button>)}
      </div>
      {summary[group].length ? <ul className="divide-y divide-border">
        {summary[group].map(person => <li key={person.personId} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2 text-sm">
          <span className="[overflow-wrap:anywhere]">{person.firstName} {person.lastName}</span>
          {person.respondedAt && <time dateTime={person.respondedAt} className="text-muted-foreground">{responseDate.format(new Date(person.respondedAt))}</time>}
        </li>)}
      </ul> : <p className="text-sm text-muted-foreground">No hay alumnos en este grupo.</p>}
    </>}
  </section>;
}

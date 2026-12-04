'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { listPortalSalaAnnouncements, savePortalSalaAnnouncementResponse, type PortalSalaAnnouncementDto } from '@athleta/api-client';
import { todayOperational, endOfOperationalDate } from '../../lib/operational-date';
import { PortalAnnouncementsCarousel } from './portal-announcements-carousel';

const credentials = { credentials: 'include' } as const;
const emptyAnnouncements: PortalSalaAnnouncementDto[] = [];

export function PortalAnnouncements({ personId, csrfToken }: { personId: string; csrfToken?: string | undefined }) {
  const queryClient = useQueryClient();
  const queryKey = React.useMemo(() => ['portal', 'sala-announcements', personId] as const, [personId]);
  const submitting = useRef(false);
  const [today, setToday] = useState(todayOperational);
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const response = await listPortalSalaAnnouncements({ ...credentials, signal });
      if (response.status !== 200) throw new Error('No pudimos cargar las publicaciones.');
      return response.data.data;
    },
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });
  const announcements = (query.data ?? emptyAnnouncements).filter(item => item.expiresOn >= today);
  const expiresOn = announcements.reduce<string | undefined>((first, item) =>
    first === undefined || item.expiresOn < first ? item.expiresOn : first, undefined);

  useEffect(() => {
    if (!expiresOn) return;
    let timer: number;
    const deadline = endOfOperationalDate(expiresOn);
    const revalidateAtExpiry = () => {
      const remaining = deadline - Date.now();
      if (remaining > 0) {
        timer = window.setTimeout(revalidateAtExpiry, Math.min(remaining, 2_147_483_647));
      } else {
        setToday(todayOperational());
        void queryClient.invalidateQueries({ queryKey, exact: true });
      }
    };
    revalidateAtExpiry();
    return () => window.clearTimeout(timer);
  }, [expiresOn, queryClient, queryKey]);

  const save = useMutation({
    mutationFn: async ({ id, participates }: { id: string; participates: boolean }) => {
      if (!csrfToken) throw new Error('No pudimos validar tu sesión. Intentá nuevamente.');
      const response = await savePortalSalaAnnouncementResponse(id, { participates }, {
        ...credentials, headers: { 'x-csrf-token': csrfToken },
      });
      if (response.status !== 200) {
        const error = response.data as unknown as { message?: unknown } | null;
        throw new Error(typeof error?.message === 'string' ? error.message : 'No pudimos guardar tu respuesta. Intentá nuevamente.');
      }
      return response.data.data;
    },
    onSuccess: async ({ participates }, { id }) => {
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData<PortalSalaAnnouncementDto[]>(queryKey, items =>
        items?.map(item => item.id === id ? { ...item, participates } : item));
      void queryClient.invalidateQueries({ queryKey, exact: true });
    },
  });

  return <PortalAnnouncementsCarousel
    announcements={announcements}
    canRespond={Boolean(csrfToken)}
    savingId={save.isPending ? save.variables.id : undefined}
    saveError={save.error && save.variables ? { id: save.variables.id, message: save.error.message } : undefined}
    onRespond={(id, participates) => {
      if (submitting.current) return;
      submitting.current = true;
      void save.mutateAsync({ id, participates }).catch(() => {}).finally(() => { submitting.current = false; });
    }}
  />;
}

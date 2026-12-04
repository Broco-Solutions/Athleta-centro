'use client';

import React, { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@athleta/ui';
import type { SalaAnnouncementDto, SalaAnnouncementResponseDto } from '@athleta/api-client';
import { todayOperational } from '../../lib/operational-date';

const date = z.iso.date({ error: 'Ingresá una fecha válida.' }).refine(value => !value.startsWith('0000'), 'Ingresá una fecha válida.');
const schema = z.object({
  title: z.string().trim().min(1, 'Ingresá un título.').refine(value => Array.from(value).length <= 120, 'Usá hasta 120 caracteres.').refine(value => !value.includes('\u0000'), 'El título incluye un carácter inválido.'),
  description: z.string().trim().min(1, 'Ingresá una descripción.').refine(value => Array.from(value).length <= 2000, 'Usá hasta 2000 caracteres.').refine(value => !value.includes('\u0000'), 'La descripción incluye un carácter inválido.'),
  eventDate: z.union([z.literal(''), date], { error: 'Ingresá una fecha válida.' }),
  eventTime: z.string().refine(value => !value || (value.length === 5 && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)), 'Ingresá una hora válida (HH:mm).'),
  expiresOn: date.refine(value => value >= todayOperational(), 'La fecha de vencimiento no puede ser anterior a hoy.'),
  requiresParticipation: z.boolean(),
}).refine(values => !values.eventTime || Boolean(values.eventDate), {
  path: ['eventDate'], message: 'Ingresá una fecha para indicar la hora del evento.',
});

type Props = {
  announcement?: SalaAnnouncementResponseDto | undefined;
  pending: boolean;
  error?: string | undefined;
  onCancel: () => void;
  onSave: (input: SalaAnnouncementDto) => Promise<void>;
};

const control = 'w-full rounded-md border border-[var(--border-control)] bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function Field({ name, label, error, help, children }: {
  name: string; label: string; error?: string | undefined; help?: string; children: React.ReactNode;
}) {
  return <div className="grid gap-1">
    <label className="text-sm font-medium" htmlFor={name}>{label}</label>
    {children}
    {help && <p id={`${name}-help`} className="text-sm text-muted-foreground">{help}</p>}
    {error && <p id={`${name}-error`} role="alert" className="text-sm text-[var(--error-text)]">{error}</p>}
  </div>;
}

export function AnnouncementForm({ announcement, pending, error, onCancel, onSave }: Props) {
  const { register, handleSubmit, setFocus, formState: { errors, isSubmitting } } = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      title: announcement?.title ?? '',
      description: announcement?.description ?? '',
      eventDate: announcement?.eventDate ?? '',
      eventTime: announcement?.eventTime ?? '',
      expiresOn: announcement?.expiresOn ?? '',
      requiresParticipation: announcement?.requiresParticipation ?? false,
    },
  });
  useEffect(() => { setFocus('title'); }, [setFocus]);
  const hasResponses = Boolean(announcement?.hasResponses);
  const saving = pending || isSubmitting;
  const submit = handleSubmit(values => onSave({
    ...values,
    requiresParticipation: hasResponses || values.requiresParticipation,
    eventDate: values.eventDate || null,
    eventTime: values.eventTime || null,
  }));
  const inputProps = (name: 'title' | 'description' | 'eventDate' | 'eventTime' | 'expiresOn', help = false) => ({
    ...register(name),
    id: name,
    className: control,
    'aria-invalid': Boolean(errors[name]),
    'aria-describedby': [help && `${name}-help`, errors[name] && `${name}-error`].filter(Boolean).join(' ') || undefined,
  });

  return <form aria-labelledby="announcement-form-heading" noValidate onSubmit={submit} className="space-y-4 rounded-lg border border-border bg-white p-4 sm:p-5">
    <h2 id="announcement-form-heading" className="text-base font-semibold">{announcement ? 'Editar publicación' : 'Nueva publicación'}</h2>
    <fieldset disabled={saving} className="min-w-0 space-y-4">
      <Field name="title" label="Título *" error={errors.title?.message}>
        <input required {...inputProps('title')} />
      </Field>
      <Field name="description" label="Descripción *" error={errors.description?.message}>
        <textarea required rows={4} {...inputProps('description')} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="eventDate" label="Fecha del evento (opcional)" error={errors.eventDate?.message}>
          <input type="date" {...inputProps('eventDate')} />
        </Field>
        <Field name="eventTime" label="Hora del evento (opcional)" error={errors.eventTime?.message}>
          <input type="time" {...inputProps('eventTime')} />
        </Field>
      </div>
      <Field name="expiresOn" label="Fecha de vencimiento *" error={errors.expiresOn?.message}
        help="La publicación permanecerá visible hasta finalizar esta fecha.">
        <input type="date" required min={todayOperational()} {...inputProps('expiresOn', true)} />
      </Field>
      <div className="space-y-1 text-sm">
        <label className="flex items-start gap-2 font-medium">
          <input type="checkbox" className="mt-0.5 size-4 accent-primary" aria-describedby="participation-help" {...register('requiresParticipation')} disabled={hasResponses} />
          Solicitar confirmación de participación
        </label>
        <p id="participation-help" className="text-muted-foreground">{hasResponses ? 'La confirmación de participación sigue activa porque ya hay respuestas registradas.' : 'Los alumnos pueden indicar si participarán y modificar su respuesta hasta el vencimiento.'}</p>
      </div>
      <div className="space-y-1 border-t border-border pt-3 text-sm text-muted-foreground">
        <p>La publicación aparecerá inmediatamente en el Portal de todos los alumnos presenciales activos.</p>
      </div>
    </fieldset>
    {error && <p role="alert" className="text-sm text-[var(--error-text)]">{error}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="secondary" disabled={saving} onClick={onCancel}>Cancelar</Button>
      <Button type="submit" variant="primary" disabled={saving}>{saving ? 'Guardando…' : announcement ? 'Guardar cambios' : 'Publicar'}</Button>
    </div>
  </form>;
}

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import type { SalaAnnouncementResponseDto } from '@athleta/api-client';
import SalaAnnouncementsPage from './page';

const server = setupServer();
const nativeFetch = globalThis.fetch;
const origin = 'http://localhost:3000';
const url = origin + '/api/sala/announcements';
const authUrl = origin + '/api/auth/session';
const session = {
  user: { id: 'professor', firstName: 'Federico', lastName: 'Prueba' },
  roles: ['PROFESSOR'], permissions: ['SALA_AGENDA_MANAGE'], csrfToken: 'csrf',
};
const active: SalaAnnouncementResponseDto = {
  id: 'active', title: 'Jornada de Sala', description: 'Primer párrafo.\nSegundo párrafo.',
  eventDate: '2026-12-19', eventTime: '00:05', expiresOn: '2026-12-18', requiresParticipation: true, hasResponses: false,
  createdBy: { firstName: 'Federico', lastName: 'Prueba' },
  createdAt: '2026-12-05T02:30:00Z', updatedAt: '2026-12-05T02:30:00Z', withdrawnAt: null, status: 'ACTIVE',
};
const history: SalaAnnouncementResponseDto[] = [
  { ...active, id: 'expired', title: 'Horario anterior', status: 'EXPIRED', eventDate: null, eventTime: null },
  { ...active, id: 'withdrawn', title: 'Encuentro retirado', status: 'WITHDRAWN', withdrawnAt: '2026-12-05T15:00:00Z', createdBy: null },
];
let rows: SalaAnnouncementResponseDto[];
let reads: number;
let client: QueryClient;

function renderPage() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><SalaAnnouncementsPage /></QueryClientProvider>);
}

function fillDraft(title: string) {
  fireEvent.change(screen.getByLabelText('Título *'), { target: { value: title } });
  fireEvent.change(screen.getByLabelText('Descripción *'), { target: { value: 'Texto de prueba' } });
  fireEvent.change(screen.getByLabelText('Fecha de vencimiento *'), { target: { value: '2026-12-20' } });
}

async function openNew() {
  fireEvent.click(await screen.findByRole('button', { name: 'Nueva publicación' }));
  return screen.getByRole('form', { name: 'Nueva publicación' });
}

beforeAll(() => {
  globalThis.fetch = ((input, init) => nativeFetch(typeof input === 'string' && input.startsWith('/') ? new URL(input, origin) : input, init)) as typeof fetch;
  server.listen({ onUnhandledRequest: 'error' });
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T02:30:00Z'));
  rows = [active, ...history];
  reads = 0;
  server.use(
    http.get(authUrl, () => HttpResponse.json({ data: session })),
    http.get(url, () => { reads++; return HttpResponse.json({ data: rows }); }),
  );
});
afterEach(() => { cleanup(); client.clear(); server.resetHandlers(); vi.useRealTimers(); });
afterAll(() => { server.close(); globalThis.fetch = nativeFetch; });

it('shows active and historical publications with local dates, plaintext and read-only history', async () => {
  rows = [{ ...active, description: '<b>Texto</b>\nSegunda línea' }, ...history];
  renderPage();
  expect(await screen.findByRole('heading', { name: 'Jornada de Sala' })).toBeVisible();
  expect(screen.getByText('Fecha del evento')).toBeVisible();
  expect(screen.getByText('19/12/2026 · 00:05 hs')).toBeVisible();
  expect(screen.getByText('Visible hasta')).toBeVisible();
  expect(screen.getByText('18/12/2026')).toBeVisible();
  expect(screen.getByText('Publicado el 04/12/2026 por Federico Prueba')).toBeVisible();
  expect(screen.getByText('Confirmación de participación')).toBeVisible();
  expect(screen.getByText('Solicitada')).toBeVisible();
  expect(screen.getByText(/<b>Texto<\/b>/)).toHaveClass('whitespace-pre-wrap');
  expect(screen.queryByText('Horario anterior')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Historial' }));
  expect(screen.getByText('Vencida')).toBeVisible();
  expect(screen.getByText('Retirada')).toBeVisible();
  expect(screen.getAllByRole('article').map(item => within(item).getByRole('heading', { level: 2 }).textContent)).toEqual(['Horario anterior', 'Encuentro retirado']);
  expect(screen.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retirar' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Más acciones' })).not.toBeInTheDocument();
});

it('publishes with confirmation off and refreshes the list', async () => {
  const created = { ...active, id: 'new', title: 'Cierre de Sala', eventDate: null, eventTime: null, requiresParticipation: false };
  server.use(http.post(url, async ({ request }) => {
    expect(request.headers.get('x-csrf-token')).toBe('csrf');
    expect(await request.json()).toEqual({
      title: 'Cierre de Sala', description: 'Texto de prueba', expiresOn: '2026-12-20', eventDate: null, eventTime: null, requiresParticipation: false,
    });
    rows = [created, ...rows];
    return HttpResponse.json({ data: created }, { status: 201 });
  }));
  renderPage();
  await screen.findByText(active.title);
  const form = await openNew();
  expect(within(form).getByRole('checkbox')).not.toBeChecked();
  fillDraft(' Cierre de Sala ');
  fireEvent.click(within(form).getByRole('button', { name: 'Publicar' }));
  expect(await screen.findByText('Publicación creada correctamente.')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Cierre de Sala' })).toBeVisible();
  expect(screen.getByText('AVISO')).toBeVisible();
  expect(screen.getByText('No solicitada')).toBeVisible();
  expect(form).not.toBeInTheDocument();
  expect(reads).toBe(2);
});

it('edits an active publication and clears its optional date and time', async () => {
  server.use(http.patch(url + '/active', async ({ request }) => {
    const patch = await request.json() as Partial<SalaAnnouncementResponseDto>;
    expect(patch).toMatchObject({ title: 'Jornada actualizada', eventDate: null, eventTime: null, requiresParticipation: false });
    const updated = { ...active, ...patch };
    rows = [updated, ...history];
    return HttpResponse.json({ data: updated });
  }));
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
  expect(screen.getByLabelText('Fecha del evento (opcional)')).toHaveValue('2026-12-19');
  expect(screen.getByLabelText('Hora del evento (opcional)')).toHaveValue('00:05');
  fireEvent.change(screen.getByLabelText('Título *'), { target: { value: 'Jornada actualizada' } });
  fireEvent.change(screen.getByLabelText('Fecha del evento (opcional)'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Hora del evento (opcional)'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  expect(await screen.findByText('Publicación actualizada correctamente.')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Jornada actualizada' })).toBeVisible();
});

it('only withdraws after confirmation and moves the item into history', async () => {
  let writes = 0;
  server.use(http.delete(url + '/active', () => {
    writes++;
    const withdrawn = { ...active, status: 'WITHDRAWN' as const, withdrawnAt: '2026-12-05T15:00:00Z' };
    rows = [withdrawn, ...history];
    return HttpResponse.json({ data: withdrawn });
  }));
  renderPage();
  const actions = await screen.findByRole('button', { name: 'Más acciones' });
  fireEvent.click(actions);
  fireEvent.click(screen.getByRole('button', { name: 'Retirar' }));
  expect(screen.getByText('¿Querés retirar esta publicación? Dejará de estar disponible para los alumnos.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(writes).toBe(0);
  fireEvent.click(actions);
  fireEvent.click(screen.getByRole('button', { name: 'Retirar' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar retiro' }));
  expect(await screen.findByText('Publicación retirada correctamente.')).toBeVisible();
  expect(screen.getByText('Todavía no hay publicaciones vigentes.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Historial' }));
  expect(screen.getByRole('heading', { name: active.title })).toBeVisible();
  expect(writes).toBe(1);
});

it('validates required fields, length, prior expiry and a missing event date, then cancels without publishing', async () => {
  renderPage();
  const form = await openNew();
  const publish = within(form).getByRole('button', { name: 'Publicar' });
  fireEvent.click(publish);
  expect(await screen.findByText('Ingresá un título.')).toBeVisible();
  expect(screen.getByText('Ingresá una descripción.')).toBeVisible();
  expect(screen.getByText('Ingresá una fecha válida.')).toBeVisible();

  fillDraft('a'.repeat(121));
  fireEvent.change(screen.getByLabelText('Descripción *'), { target: { value: 'a'.repeat(2001) } });
  fireEvent.change(screen.getByLabelText('Fecha de vencimiento *'), { target: { value: '2026-12-03' } });
  fireEvent.change(screen.getByLabelText('Hora del evento (opcional)'), { target: { value: '09:30' } });
  fireEvent.click(publish);
  expect(await screen.findByText('Usá hasta 120 caracteres.')).toBeVisible();
  expect(screen.getByText('Usá hasta 2000 caracteres.')).toBeVisible();
  expect(screen.getByText('La fecha de vencimiento no puede ser anterior a hoy.')).toBeVisible();
  expect(screen.getByText('Ingresá una fecha para indicar la hora del evento.')).toBeVisible();
  fireEvent.click(within(form).getByRole('button', { name: 'Cancelar' }));
  expect(form).not.toBeInTheDocument();
});

it('prevents duplicate requests during a save and preserves the form after a failed request', async () => {
  let writes = 0;
  let resolve!: () => void;
  const pending = new Promise<void>(done => { resolve = done; });
  server.use(http.post(url, async () => {
    writes++;
    await pending;
    return HttpResponse.json({ code: 'FAILURE' }, { status: 500 });
  }));
  renderPage();
  const form = await openNew();
  fillDraft('Aviso sin guardar');
  fireEvent.submit(form);
  fireEvent.submit(form);
  const saving = await screen.findByRole('button', { name: 'Guardando…' });
  expect(saving).toBeDisabled();
  await waitFor(() => expect(writes).toBe(1));
  resolve();
  expect(await screen.findByText('No pudimos guardar la publicación. Intentá nuevamente.')).toBeVisible();
  expect(screen.getByLabelText('Título *')).toHaveValue('Aviso sin guardar');
  expect(screen.getByLabelText('Descripción *')).toHaveValue('Texto de prueba');
  expect(screen.getByLabelText('Fecha de vencimiento *')).toHaveValue('2026-12-20');
  expect(writes).toBe(1);
});

it('does not fetch publications or offer controls without permission', async () => {
  server.use(http.get(authUrl, () => HttpResponse.json({ data: { ...session, roles: ['OSTEOPATH'], permissions: [] } })));
  renderPage();
  expect(await screen.findByText('No tenés permiso para gestionar eventos y anuncios.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Nueva publicación' })).not.toBeInTheDocument();
  expect(reads).toBe(0);
});

it('offers a retry after a query error and presents both empty states', async () => {
  let fail = true;
  server.use(http.get(url, () => fail ? HttpResponse.json({}, { status: 503 }) : HttpResponse.json({ data: [] })));
  renderPage();
  expect(await screen.findByText('No pudimos cargar las publicaciones.')).toBeVisible();
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByText('Todavía no hay publicaciones vigentes.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Historial' }));
  expect(screen.getByText('Todavía no hay publicaciones en el historial.')).toBeVisible();
});

it('fetches live and historical details on demand and switches between nominal groups', async () => {
  rows = [{ ...active, hasResponses: true }, { ...active, id: 'info', title: 'Comunicado', requiresParticipation: false }, ...history];
  let responseReads = 0;
  server.use(http.get(url + '/:id/responses', ({ params }) => {
    responseReads++;
    return HttpResponse.json({ data: {
      participantsCount: 1, nonParticipantsCount: 1, pendingCount: 1, total: 3,
      participants: [{ personId: '1', firstName: 'Mara', lastName: params.id === 'active' ? 'Álvarez' : 'Histórica', respondedAt: '2026-12-05T03:00:00Z' }],
      nonParticipants: [{ personId: '2', firstName: 'Milo', lastName: 'Díaz', respondedAt: '2026-12-05T03:00:00Z' }],
      pending: [{ personId: '3', firstName: 'Lina', lastName: 'Acosta', respondedAt: null }],
    } });
  }));
  renderPage();
  const view = await screen.findByRole('button', { name: 'Ver participantes' });
  expect(responseReads).toBe(0);
  const info = screen.getByRole('heading', { name: 'Comunicado' }).closest('article')!;
  expect(within(info).queryByRole('button', { name: 'Ver participantes' })).not.toBeInTheDocument();
  fireEvent.click(view);
  expect(await screen.findByText('Mara Álvarez')).toBeVisible();
  expect(screen.getByText('2 de 3 alumnos respondieron')).toBeVisible();
  expect(screen.getByRole('columnheader', { name: 'Fecha de respuesta' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Participan (1)' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'No participan (1)' }));
  expect(screen.getByText('Milo Díaz')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Sin responder (1)' }));
  expect(screen.getByText('Lina Acosta')).toBeVisible();
  expect(screen.getAllByRole('columnheader').map(header => header.textContent)).toEqual(['Alumno']);
  expect(responseReads).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Historial' }));
  const historic = screen.getByRole('heading', { name: 'Encuentro retirado' }).closest('article')!;
  fireEvent.click(within(historic).getByRole('button', { name: 'Ver participantes' }));
  expect(await screen.findByText('Mara Histórica')).toBeVisible();
  expect(responseReads).toBe(2);
});

it('offers a retry for tracking errors and locks the checkbox when there are answers', async () => {
  rows = [{ ...active, hasResponses: true }];
  server.use(
    http.get(url + '/active/responses', () => HttpResponse.json({}, { status: 503 })),
    http.patch(url + '/active', async ({ request }) => {
      const patch = await request.json() as Partial<SalaAnnouncementResponseDto>;
      expect(patch.requiresParticipation).toBe(true);
      rows = [{ ...active, ...patch, hasResponses: true }];
      return HttpResponse.json({ data: rows[0] });
    }),
  );
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Ver participantes' }));
  expect(await screen.findByText('No pudimos cargar las respuestas.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Reintentar' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
  expect(screen.getByRole('checkbox')).toBeDisabled();
  expect(screen.getByRole('checkbox')).toBeChecked();
  expect(screen.getByText('La confirmación de participación sigue activa porque ya hay respuestas registradas.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  expect(await screen.findByText('Publicación actualizada correctamente.')).toBeVisible();
});

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import type { SaveRoutineWeightsDto, RoutineExerciseWeightsDto, TrainingRoutineVersionDto } from '@athleta/api-client';
import PortalRoutine from './page';
vi.mock('next/navigation', () => ({ usePathname: () => '/portal/sala/rutina' }));
const base = 'http://localhost:3000/api/portal';
const exercise = { id: 'e1', exerciseDefinitionId: 'press', exerciseName: 'Press', position: 1, blockPosition: null, series: '4', repetitions: '10', duration: null, load: '30', rest: '60 s', notes: 'Controlado' };
const shortUrl = 'https://www.youtube.com/shorts/Ab_cD-12345';
function routine(n: number, effectiveFrom: string): TrainingRoutineVersionDto {
  return { id: `r${n}`, version: n, status: n === 1 ? 'ACTIVE' : 'SCHEDULED', createdOn: '2026-01-01', effectiveFrom, effectiveUntil: null, days: [{ id: `d${n}`, name: `Fuerza ${n}`, position: 1, exercises: [{ ...exercise, id: `e${n}`, exerciseName: n === 1 ? 'Press' : 'Remo' }] }, { id: `extra${n}`, name: `Movilidad ${n}`, position: 2, exercises: [{ ...exercise, id: `extra-e${n}` }] }] };
}
const server = setupServer();
const nativeFetch = globalThis.fetch;
let records: Map<string, RoutineExerciseWeightsDto[]>;
let routines: TrainingRoutineVersionDto[];
let saves: SaveRoutineWeightsDto[];
let today: string;
const weightsPath = `${base}/sala/routines/:routineId/days/:dayId/weights`;
function renderRoutine(client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })) {
  render(<QueryClientProvider client={client}><PortalRoutine/></QueryClientProvider>); return client;
}
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => nativeFetch(typeof input === 'string' && input.startsWith('/') ? new URL(input, 'http://localhost:3000') : input, init)) as typeof fetch;
  server.listen({ onUnhandledRequest: 'error' });
});
beforeEach(() => {
  records = new Map(); saves = []; today = '2026-11-03'; routines = [routine(1, '2026-10-01')];
  server.use(
    http.get(`${base}/auth/session`, () => HttpResponse.json({ data: { csrfToken: 'csrf' } })),
    http.get(`${base}/sala/training-context`, () => {
      const active = [...routines].reverse().find(r => r.effectiveFrom <= today && (!r.effectiveUntil || today < r.effectiveUntil));
      return HttpResponse.json({ data: { today, routines, routine: active ?? null } });
    }),
    http.get(weightsPath, ({ params }) => HttpResponse.json({ data: records.get(`${params.routineId}:${params.dayId}`) ?? [] })),
    http.put(weightsPath, async ({ request, params }) => {
      expect(request.headers.get('x-csrf-token')).toBe('csrf');
      const body = await request.json() as SaveRoutineWeightsDto;
      saves.push(body);
      const key = `${params.routineId}:${params.dayId}`;
      const rows = records.get(key) ?? [];
      for (const change of body.changes) {
        let row = rows.find(entry => entry.id === change.id);
        if (!row) {
          row = { id: change.id, exerciseName: '', retired: false, weights: [null, null, null, null] };
          rows.push(row);
        }
        row.weights[change.weekNumber - 1] = change.weightKg;
      }
      records.set(key, rows);
      return HttpResponse.json({ data: rows });
    }),
  );
});
afterEach(() => { cleanup(); server.resetHandlers(); vi.restoreAllMocks(); });
afterAll(() => { server.close(); globalThis.fetch = nativeFetch; });
async function open(name = 'Press') { fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name}`) })); }

it('loads only valid videos on demand from independent buttons on collapsed cards', async () => {
  routines[0]!.days[0]!.exercises = [
    { ...exercise, youtubeVideoUrl: shortUrl },
    ...[undefined, null, '', 'https://invalid.test/shorts/Ab_cD-12345'].map((url, index) => ({
      ...exercise, id: `invalid-${index}`, exerciseName: `Ejercicio ${index}`, position: index + 2,
      ...(url === undefined ? {} : { youtubeVideoUrl: url }),
    })),
  ];
  renderRoutine();
  const video = await screen.findByRole('button', { name: 'Ver video de Press' });
  const card = screen.getByRole('button', { name: /^Press/ });
  expect(screen.getAllByRole('button', { name: /^Ver video/ })).toEqual([video]);
  expect(video).toHaveAttribute('type', 'button');
  expect(card).not.toContainElement(video);
  expect(document.querySelectorAll('iframe')).toHaveLength(0);
  const submit = vi.fn();
  video.closest('form')!.addEventListener('submit', submit);
  fireEvent.click(video);
  expect(card).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  const dialog = screen.getByRole('dialog', { name: 'Press' });
  expect(document.querySelectorAll('iframe')).toHaveLength(1);
  const player = within(dialog).getByTitle('Video de YouTube de Press');
  expect(player).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/Ab_cD-12345');
  expect(player).toHaveAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  expect(player).toHaveAttribute('allowfullscreen');
  expect(within(dialog).getByText('Si el video no se reproduce, consultá con tu profesor.')).toBeVisible();
  fireEvent(dialog, new Event('cancel', { cancelable: true }));
  expect(document.querySelectorAll('iframe')).toHaveLength(0);
  expect(video).toHaveFocus();
  expect(card).toHaveAttribute('aria-expanded', 'false');
  expect(submit).not.toHaveBeenCalled();
});

it('keeps the saved weight and the exact draft values through video open and close until the student saves', async () => {
  routines[0]!.days[0]!.exercises[0]!.youtubeVideoUrl = shortUrl;
  records.set('r1:d1', [{ id: 'e1', exerciseName: 'Press', retired: false, weights: [null, null, '42.5', null] }]);
  const confirm = vi.spyOn(window, 'confirm');
  renderRoutine();
  await open();
  fireEvent.change(screen.getByLabelText(/Semana 1/), { target: { value: '50' } });
  fireEvent.change(screen.getByLabelText(/Semana 2/), { target: { value: '55' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ver video de Press' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar video' }));

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(document.querySelectorAll('iframe')).toHaveLength(0);
  expect(screen.getByRole('button', { name: /^Press/ })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getAllByRole('textbox').map(input => (input as HTMLInputElement).value)).toEqual(['50', '55', '42,5', '']);
  expect(saves).toHaveLength(0);
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]!);
  await screen.findByText('Pesos guardados correctamente.');
  expect(saves).toEqual([{ changes: [
    { id: 'e1', weekNumber: 1, weightKg: '50', previousWeightKg: null },
    { id: 'e1', weekNumber: 2, weightKg: '55', previousWeightKg: null },
  ] }]);
  expect(screen.getAllByRole('textbox').map(input => (input as HTMLInputElement).value)).toEqual(['50', '55', '42,5', '']);
});

it('offers videos for warm-up and grouped exercises on a future read-only routine', async () => {
  const future = { ...routine(2, '2026-12-01'), onlineStudentId: 'online-1' };
  future.days[0]!.exercises = [
    { ...exercise, id: 'warm-up', exerciseName: 'Entrada con movilidad', blockPosition: 0, youtubeVideoUrl: shortUrl },
    { ...exercise, id: 'grouped', exerciseName: 'Remo agrupado', position: 2, blockPosition: 1, youtubeVideoUrl: 'https://youtu.be/XY_zA-67890' },
  ];
  routines.push(future);
  renderRoutine();
  await screen.findByRole('heading', { name: 'Fuerza 1' });
  fireEvent.click(screen.getByRole('button', { name: 'Mes siguiente' }));
  await screen.findByRole('heading', { name: 'Entrada en calor' });
  fireEvent.click(screen.getByRole('button', { name: 'Ver video de Entrada con movilidad' }));
  expect(screen.getByRole('dialog', { name: 'Entrada con movilidad' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar reproductor' }));
  await open('Remo agrupado');
  expect(screen.getAllByRole('textbox').every(input => input.hasAttribute('readonly'))).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Ver video de Remo agrupado' }));
  expect(screen.getByRole('dialog', { name: 'Remo agrupado' })).toBeVisible();
  expect(screen.getByTitle('Video de YouTube de Remo agrupado')).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/XY_zA-67890');
  expect(document.querySelectorAll('iframe')).toHaveLength(1);
});

it('closes a stale player after a normal context refresh and uses the latest link on reopening', async () => {
  const entry = routines[0]!.days[0]!.exercises[0]!;
  entry.youtubeVideoUrl = shortUrl;
  const client = renderRoutine();
  const video = await screen.findByRole('button', { name: 'Ver video de Press' });
  fireEvent.click(video);
  entry.youtubeVideoUrl = 'https://youtu.be/XY_zA-67890';
  await act(() => client.invalidateQueries({ queryKey: ['portal', 'training-context'] }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(video).toHaveFocus();
  fireEvent.click(video);
  expect(screen.getByTitle('Video de YouTube de Press')).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/XY_zA-67890');
  entry.youtubeVideoUrl = null;
  await act(() => client.invalidateQueries({ queryKey: ['portal', 'training-context'] }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.queryByRole('button', { name: 'Ver video de Press' })).not.toBeInTheDocument();
  expect(document.querySelectorAll('iframe')).toHaveLength(0);
});

it('has a single routine without period selector and four initially empty fields per exercise', async () => {
  renderRoutine(); await screen.findByRole('heading', { name: 'Fuerza 1' });
  expect(screen.queryByRole('region', { name: 'Períodos de rutina' })).not.toBeInTheDocument();
  const card = await screen.findByRole('button', { name: /^Press/ }); expect(card).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument(); await open();
  const inputs = screen.getAllByRole('textbox'); expect(inputs).toHaveLength(4);
  expect(inputs.map(input => (input as HTMLInputElement).labels?.[0]?.textContent)).toEqual([1, 2, 3, 4].map(week => `Semana ${week} — Press, ejercicio 1`));
  expect(screen.queryByLabelText(/Semana [56]/)).not.toBeInTheDocument();
  inputs.forEach(input => { expect(input).toHaveValue(''); expect(input).toBeEnabled(); });
  expect(screen.queryByText(/26\/10/)).not.toBeInTheDocument(); expect(screen.queryByLabelText('Fecha del entrenamiento')).not.toBeInTheDocument();
});
it.each(['2026-11-03', '2026-11-16'])('selects the effective version on %s and keeps days from exactly one version', async date => {
  today = date; routines = [routine(1, '2026-11-01'), routine(2, '2026-11-15')];
  records.set('r1:d1', [{ id: 'e1', exerciseName: 'Press', retired: false, weights: ['25', null, null, null] }]);
  records.set('r2:d2', [{ id: 'e2', exerciseName: 'Remo', retired: false, weights: ['35', null, null, null] }]);
  renderRoutine(); const expected = date.endsWith('03') ? 1 : 2;
  await screen.findByRole('heading', { name: `Fuerza ${expected}` });
  const periods = screen.getByRole('region', { name: 'Períodos de rutina' }); expect(within(periods).getAllByRole('button')).toHaveLength(2);
  const nav = screen.getByRole('navigation', { name: 'Días de la rutina' }); expect(within(nav).getAllByRole('button')).toHaveLength(2);
  expect(within(nav).queryByRole('button', { name: `Fuerza ${expected === 1 ? 2 : 1}` })).not.toBeInTheDocument();
  fireEvent.click(within(periods).getByRole('button', { name: new RegExp(`Rutina ${expected === 1 ? 2 : 1}$`) }));
  await screen.findByRole('heading', { name: `Fuerza ${expected === 1 ? 2 : 1}` });
  await open(expected === 1 ? 'Remo' : 'Press'); expect(screen.getAllByRole('textbox')).toHaveLength(4);
  expect(screen.getByLabelText(/Semana 1/)).toHaveValue(expected === 1 ? '35' : '25');
});
it('hides zero-period versions and keeps future assignment from replacing today', async () => {
  routines = [routine(1, '2026-10-01'), routine(2, '2026-10-01'), routine(3, '2026-12-01')];
  renderRoutine(); await screen.findByRole('heading', { name: 'Fuerza 2' });
  expect(screen.queryByRole('region', { name: 'Períodos de rutina' })).not.toBeInTheDocument();
  expect(screen.getByRole('navigation', { name: 'Días de la rutina' })).not.toHaveTextContent('Fuerza 1');
});
it('saves changes in one request and reads the same four slots across months and a new session', async () => {
  renderRoutine(); await open();
  fireEvent.change(screen.getByLabelText(/Semana 2/), { target: { value: '42,5' } });
  fireEvent.change(screen.getByLabelText(/Semana 4/), { target: { value: '0' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]!);
  await screen.findByText('Pesos guardados correctamente.');
  expect(saves).toEqual([{ changes: [
    { id: 'e1', weekNumber: 2, weightKg: '42.5', previousWeightKg: null },
    { id: 'e1', weekNumber: 4, weightKg: '0', previousWeightKg: null },
  ] }]);
  expect(screen.getByLabelText(/Semana 2/)).toHaveValue('42,5');
  expect(screen.getByRole('button', { name: /^Press/ })).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Mes siguiente' })); await open();
  expect(screen.getAllByRole('textbox').map(input => (input as HTMLInputElement).value)).toEqual(['', '42,5', '', '0']);
  cleanup(); renderRoutine(); await open();
  expect(screen.getByLabelText(/Semana 2/)).toHaveValue('42,5');
});
it('preserves drafts and manual period choice through refetch and cancelled context changes', async () => {
  routines = [routine(1, '2026-11-01'), routine(2, '2026-11-15')]; const client = renderRoutine(); await open();
  fireEvent.change(screen.getByLabelText(/Semana 1/), { target: { value: '40' } });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' })); expect(confirm).toHaveBeenCalledWith('Tenés pesos sin guardar. ¿Querés descartarlos y continuar?'); expect(screen.getByLabelText(/Semana 1/)).toHaveValue('40');
  fireEvent.click(screen.getByRole('button', { name: /Rutina 2$/ })); expect(screen.getByLabelText(/Semana 1/)).toHaveValue('40');
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Días de la rutina' })).getByRole('button', { name: 'Movilidad 1' })); expect(screen.getByLabelText(/Semana 1/)).toHaveValue('40');
  await client.invalidateQueries({ queryKey: ['portal', 'training-context'] }); expect(screen.getByLabelText(/Semana 1/)).toHaveValue('40');
  confirm.mockReturnValue(true); fireEvent.click(screen.getByRole('button', { name: /Rutina 2$/ })); await open('Remo');
  expect(screen.getByLabelText(/Semana 1/)).toHaveValue('');
  await client.invalidateQueries({ queryKey: ['portal', 'training-context'] }); expect(screen.getByRole('heading', { name: 'Fuerza 2' })).toBeInTheDocument();
});
it('retrospectively uses the first prescription without changing its effective date', async () => {
  routines = [routine(1, '2026-11-03')]; renderRoutine(); await screen.findByRole('heading', { name: 'Fuerza 1' });
  fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' })); await screen.findByText('Carga de historial anterior'); await open();
  expect(screen.getAllByRole('textbox')).toHaveLength(4); expect(routines[0]?.effectiveFrom).toBe('2026-11-03');
});
it('keeps all values and open cards on network error and invalid input', async () => {
  server.use(http.put(weightsPath, () => HttpResponse.json({ message: 'Error de guardado' }, { status: 500 })));
  renderRoutine(); await open(); fireEvent.change(screen.getByLabelText(/Semana 3/), { target: { value: '-1' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]!); await screen.findByText('Ingresá un peso válido, sin valores negativos.');
  expect(screen.getByLabelText(/Semana 3/)).toHaveValue('-1');
  fireEvent.change(screen.getByLabelText(/Semana 3/), { target: { value: '45' } }); fireEvent.click(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]!);
  await screen.findByText('Error de guardado'); expect(screen.getByLabelText(/Semana 3/)).toHaveValue('45'); expect(screen.getByRole('button', { name: /^Press/ })).toHaveAttribute('aria-expanded', 'true');
});

it('shows an empty assigned day without an empty weights form', async () => {
  routines[0]!.days[0]!.exercises = [];
  renderRoutine();
  expect(await screen.findByText('No hay ejercicios asignados a este día')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Guardar pesos' })).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});

it('shows the existing empty message during a retirement gap and keeps the historical month available', async () => {
  today = '2026-11-13';
  routines = [{ ...routine(1, '2026-10-01'), status: 'HISTORICAL', effectiveUntil: '2026-11-13' }, routine(2, '2026-12-01')];
  routines[0]!.days[0]!.exercises[0]!.youtubeVideoUrl = shortUrl;
  renderRoutine();
  expect(await screen.findByText('No hay una rutina vigente para este período.')).toBeInTheDocument();
  expect(screen.queryByText(/Período vigente/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' }));
  expect(await screen.findByRole('heading', { name: 'Fuerza 1' })).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Ver video de Press' }));
  expect(screen.getByRole('dialog', { name: 'Press' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar video' }));
  fireEvent.click(screen.getByRole('button', { name: 'Volver al mes actual' }));
  expect(await screen.findByText('No hay una rutina vigente para este período.')).toBeInTheDocument();
});

it('keeps the routine editable through the review and offers its weights after replacement', async () => {
  today = '2026-12-10';
  const current = { ...routine(1, '2026-11-13'), effectiveUntil: '2026-12-20' };
  routines = [current];
  const client = renderRoutine();
  await open();
  expect(screen.getByText('Rutina 1 · Período vigente')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/Semana 1/), { target: { value: '42' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]!);
  await screen.findByText('Pesos guardados correctamente.');

  today = '2026-12-11';
  await client.invalidateQueries({ queryKey: ['portal', 'training-context'] });
  expect(await screen.findByText('Rutina 1 · Período vigente')).toBeInTheDocument();
  await screen.findByLabelText(/Semana 1/);
  fireEvent.change(screen.getByLabelText(/Semana 1/), { target: { value: '46' } });
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]).toBeEnabled());
  fireEvent.click(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]!);
  await waitFor(() => expect(saves).toHaveLength(2));
  await screen.findByText('Pesos guardados correctamente.');
  expect(saves[1]?.changes).toEqual([{ id: 'e1', weekNumber: 1, weightKg: '46', previousWeightKg: '42' }]);

  today = '2026-12-20';
  routines = [{ ...current, status: 'HISTORICAL' }, { ...routine(2, '2026-12-20'), status: 'ACTIVE' }];
  await client.invalidateQueries({ queryKey: ['portal', 'training-context'] });
  await screen.findByText('Rutina 2 · Período vigente');
  expect(screen.queryByRole('heading', { name: 'Fuerza 1' })).not.toBeInTheDocument();

  fireEvent.click(within(screen.getByRole('region', { name: 'Períodos de rutina' })).getByRole('button', { name: /Rutina 1$/ }));
  await open();
  expect(screen.getByLabelText(/Semana 1/)).toHaveValue('46');
  expect(screen.getAllByRole('textbox')).toHaveLength(4);
  expect(screen.queryByText(/Período vigente/)).not.toBeInTheDocument();
});

it('shows the warm-up before the rest of each day and saves weights without filling it', async () => {
  const active = routine(1, '2026-10-01');
  routines = [{ ...active, days: active.days.map(day => ({ ...day, exercises: [
    { ...exercise, id: `mobility-${day.id}`, exerciseName: 'Movilidad de cadera', exerciseDefinitionId: 'mobility', blockPosition: 0, series: '2', repetitions: null, duration: '30', load: null, rest: null },
    ...day.exercises.map(entry => ({ ...entry, position: 2 })),
  ] })) }];
  renderRoutine();
  const heading = await screen.findByRole('heading', { name: 'Entrada en calor' });
  const press = await screen.findByRole('button', { name: /^Press/ });
  expect(heading.compareDocumentPosition(press) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(press);
  fireEvent.change(screen.getByLabelText(/Semana 1.*Press/), { target: { value: '38' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]!);
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.changes).toEqual([{ id: 'e1', weekNumber: 1, weightKg: '38', previousWeightKg: null }]);
  fireEvent.click(screen.getByRole('button', { name: 'Movilidad 1' }));
  expect(await screen.findByRole('heading', { name: 'Entrada en calor' })).toBeVisible();
});

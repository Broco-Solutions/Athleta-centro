import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import type { SaveRoutineWeightsDto, RoutineExerciseWeightsDto, TrainingRoutineVersionDto } from '@athleta/api-client';
import PortalRoutine from './page';
vi.mock('next/navigation', () => ({ usePathname: () => '/portal/sala/rutina' }));
const base = 'http://localhost:3000/api/portal';
const exercise = { id: 'e1', exerciseDefinitionId: 'press', exerciseName: 'Press', position: 1, blockPosition: null, series: '4', repetitions: '10', duration: null, load: '30', rest: '60 s', notes: 'Controlado' };
function routine(n: number, effectiveFrom: string): TrainingRoutineVersionDto {
  return { id: `r${n}`, version: n, status: n === 1 ? 'ACTIVE' : 'SCHEDULED', createdOn: '2026-01-01', effectiveFrom, effectiveUntil: null, days: [{ id: `d${n}`, name: `Fuerza ${n}`, position: 1, exercises: [{ ...exercise, id: `e${n}`, exerciseName: n === 1 ? 'Press' : 'Remo' }] }, { id: `extra${n}`, name: `Movilidad ${n}`, position: 2, exercises: [{ ...exercise, id: `extra-e${n}` }] }] };
}
const server = setupServer();
const nativeFetch = globalThis.fetch;
let records: Map<string, RoutineExerciseWeightsDto[]>;
let routines: TrainingRoutineVersionDto[];
let saves: SaveRoutineWeightsDto[];
let today: string;
let weightRequests: string[];
const weightRoute = `${base}/sala/routines/:routineId/days/:dayId/weights`;
function renderRoutine(client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })) {
  render(<QueryClientProvider client={client}><PortalRoutine/></QueryClientProvider>); return client;
}
beforeAll(() => {
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => nativeFetch(typeof input === 'string' && input.startsWith('/') ? new URL(input, 'http://localhost:3000') : input, init)) as typeof fetch;
  server.listen({ onUnhandledRequest: 'error' });
});
beforeEach(() => {
  records = new Map(); saves = []; weightRequests = []; today = '2026-11-03'; routines = [routine(1, '2026-10-01')];
  server.use(
    http.get(`${base}/auth/session`, () => HttpResponse.json({ data: { csrfToken: 'csrf' } })),
    http.get(`${base}/sala/training-context`, () => {
      const active = routines.findLast(routine => routine.effectiveFrom <= today && (!routine.effectiveUntil || routine.effectiveUntil > today));
      return HttpResponse.json({ data: { today, routines, routine: active ?? null } });
    }),
    http.get(weightRoute, ({ params }) => {
      const key = `${params.routineId}/${params.dayId}`;
      weightRequests.push(key);
      return HttpResponse.json({ data: records.get(key) ?? [] });
    }),
    http.put(weightRoute, async ({ request, params }) => {
      expect(request.headers.get('x-csrf-token')).toBe('csrf');
      const body = await request.json() as SaveRoutineWeightsDto;
      saves.push(body);
      const key = `${params.routineId}/${params.dayId}`;
      const rows = records.get(key) ?? [];
      for (const change of body.changes) {
        let row = rows.find(row => row.id === change.id);
        if (!row) {
          row = { id: change.id, exerciseName: 'Press', retired: false, weights: Array<string | null>(4).fill(null) };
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
  expect(weightRequests).toEqual(['r1/d1']);
});
it.each(['2026-11-03', '2026-11-16'])('selects the effective version on %s and keeps days from exactly one version', async date => {
  today = date; routines = [routine(1, '2026-11-01'), routine(2, '2026-11-15')];
  renderRoutine(); const expected = date.endsWith('03') ? 1 : 2;
  await screen.findByRole('heading', { name: `Fuerza ${expected}` });
  const periods = screen.getByRole('region', { name: 'Períodos de rutina' }); expect(within(periods).getAllByRole('button')).toHaveLength(2);
  const nav = screen.getByRole('navigation', { name: 'Días de la rutina' }); expect(within(nav).getAllByRole('button')).toHaveLength(2);
  expect(within(nav).queryByRole('button', { name: `Fuerza ${expected === 1 ? 2 : 1}` })).not.toBeInTheDocument();
  fireEvent.click(within(periods).getByRole('button', { name: new RegExp(`Rutina ${expected === 1 ? 2 : 1}$`) }));
  await screen.findByRole('heading', { name: `Fuerza ${expected === 1 ? 2 : 1}` });
  await open(expected === 1 ? 'Remo' : 'Press'); expect(screen.getAllByRole('textbox')).toHaveLength(4);
});
it('hides zero-period versions and keeps future assignment from replacing today', async () => {
  routines = [routine(1, '2026-10-01'), routine(2, '2026-10-01'), routine(3, '2026-12-01')];
  renderRoutine(); await screen.findByRole('heading', { name: 'Fuerza 2' });
  expect(screen.queryByRole('region', { name: 'Períodos de rutina' })).not.toBeInTheDocument();
  expect(screen.getByRole('navigation', { name: 'Días de la rutina' })).not.toHaveTextContent('Fuerza 1');
});
it('saves changed cells in one request and keeps values and open cards on month change', async () => {
  renderRoutine(); await open();
  fireEvent.change(screen.getByLabelText(/Semana 2/), { target: { value: '42,5' } });
  fireEvent.change(screen.getByLabelText(/Semana 4/), { target: { value: '0' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]!);
  await screen.findByText('Pesos guardados correctamente.');
  expect(saves).toEqual([{ changes: [
    { id: 'e1', weekNumber: 2, previousWeightKg: null, weightKg: '42.5' },
    { id: 'e1', weekNumber: 4, previousWeightKg: null, weightKg: '0' },
  ] }]);
  expect(screen.getByLabelText(/Semana 2/)).toHaveValue('42,5');
  expect(screen.getByRole('button', { name: /^Press/ })).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Mes siguiente' }));
  expect(screen.getByLabelText(/Semana 2/)).toHaveValue('42,5');
  expect(screen.getByLabelText(/Semana 4/)).toHaveValue('0');
  fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' }));
  expect(screen.getByLabelText(/Semana 2/)).toHaveValue('42,5');
  expect(weightRequests).toEqual(['r1/d1']);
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
  fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' })); await screen.findByText('Rutinas del período'); await open();
  expect(screen.getAllByRole('textbox')).toHaveLength(4); expect(routines[0]?.effectiveFrom).toBe('2026-11-03');
});
it('keeps all values and open cards on network error and invalid input', async () => {
  server.use(http.put(weightRoute, () => HttpResponse.json({ message: 'Error de guardado' }, { status: 500 }), { once: true }));
  renderRoutine(); await open(); fireEvent.change(screen.getByLabelText(/Semana 3/), { target: { value: '-1' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]!); await screen.findByText('Ingresá un peso válido, sin valores negativos.');
  expect(screen.getByLabelText(/Semana 3/)).toHaveValue('-1');
  fireEvent.change(screen.getByLabelText(/Semana 3/), { target: { value: '45' } }); fireEvent.click(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]!);
  await screen.findByText('Error de guardado'); expect(screen.queryByText('Pesos guardados correctamente.')).not.toBeInTheDocument(); expect(screen.getByLabelText(/Semana 3/)).toHaveValue('45'); expect(screen.getByRole('button', { name: /^Press/ })).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]!);
  await screen.findByText('Pesos guardados correctamente.');
  expect(screen.getByLabelText(/Semana 3/)).toHaveValue('45');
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
  renderRoutine();
  expect(await screen.findByText('No hay una rutina vigente para este período.')).toBeInTheDocument();
  expect(screen.queryByText(/Período vigente/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' }));
  expect(await screen.findByRole('heading', { name: 'Fuerza 1' })).toBeInTheDocument();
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
  expect(saves[1]?.changes[0]?.weightKg).toBe('46');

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
  expect(saves[0]!.changes).toEqual([{ id: 'e1', weekNumber: 1, previousWeightKg: null, weightKg: '38' }]);
  fireEvent.click(screen.getByRole('button', { name: 'Movilidad 1' }));
  expect(await screen.findByRole('heading', { name: 'Entrada en calor' })).toBeVisible();
});

it('keeps the chronological November–December slots when refreshing around a draft', async () => {
  today = '2026-12-02';
  routines = [routine(1, '2026-11-17')];
  records.set('r1/d1', [{ id: 'e1', exerciseName: 'Press', retired: false, weights: ['20', '22', '24', '26'] }]);
  const client = renderRoutine();
  await open();
  expect(screen.getAllByRole('textbox').map(input => (input as HTMLInputElement).value)).toEqual(['20', '22', '24', '26']);
  records.set('r1/d1', [{ id: 'e1', exerciseName: 'Press', retired: false, weights: ['20', '22', '24', '27'] }]);
  await client.invalidateQueries({ queryKey: ['portal', 'routine-weights', 'r1', 'd1'] });
  await waitFor(() => expect(screen.getByLabelText(/Semana 4/)).toHaveValue('27'));
  fireEvent.change(screen.getByLabelText(/Semana 2/), { target: { value: '29' } });
  records.set('r1/d1', [{ id: 'e1', exerciseName: 'Press', retired: false, weights: ['20', '22', '25', '27'] }]);
  await client.invalidateQueries({ queryKey: ['portal', 'routine-weights', 'r1', 'd1'] });
  expect(screen.getByLabelText(/Semana 2/)).toHaveValue('29');
  fireEvent.click(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]!);
  await screen.findByText('Pesos guardados correctamente.');
  expect(screen.getAllByRole('textbox').map(input => (input as HTMLInputElement).value)).toEqual(['20', '29', '25', '27']);
});

it.each([
  { initial: ['35', null, null, null], weekNumber: 2 },
  { initial: ['35', '36', null, null], weekNumber: 3 },
])('continues partial November weights in operational week $weekNumber', async ({ initial, weekNumber }) => {
  today = '2026-12-02';
  routines = [routine(1, '2026-11-17')];
  records.set('r1/d1', [{ id: 'e1', exerciseName: 'Press', retired: false, weights: initial }]);
  const visibleWeights = () => screen.getAllByRole('textbox').map(input => (input as HTMLInputElement).value);
  renderRoutine();
  await open();
  expect(visibleWeights()).toEqual(initial.map(weight => weight ?? ''));
  fireEvent.change(screen.getByLabelText(new RegExp(`Semana ${weekNumber}`)), { target: { value: '38' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Guardar pesos' })[0]!);
  await screen.findByText('Pesos guardados correctamente.');
  expect(saves).toEqual([{ changes: [{ id: 'e1', weekNumber, previousWeightKg: null, weightKg: '38' }] }]);
  cleanup();
  renderRoutine();
  await open();
  expect(visibleWeights()).toEqual(initial.map((weight, index) => index === weekNumber - 1 ? '38' : (weight ?? '')));
});

it('shows an initial error with retry instead of an empty form', async () => {
  server.use(http.get(weightRoute, () => HttpResponse.error(), { once: true }));
  renderRoutine();
  expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar los pesos');
  expect(screen.queryByRole('button', { name: /^Press/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  await open();
  expect(screen.getAllByRole('textbox')).toHaveLength(4);
});

it('does not apply a delayed response for another day to the visible form', async () => {
  let release: () => void = () => {};
  const slow = new Promise<void>(resolve => { release = resolve; });
  server.use(http.get(weightRoute, async ({ params }) => {
    if (params.dayId === 'd1') await slow;
    const id = params.dayId === 'd1' ? 'e1' : 'extra-e1';
    return HttpResponse.json({ data: [{ id, exerciseName: 'Press', retired: false, weights: [id === 'e1' ? '20' : '50', null, null, null] }] });
  }));
  renderRoutine();
  await screen.findByText('Cargando pesos de la rutina…');
  fireEvent.click(screen.getByRole('button', { name: 'Movilidad 1' }));
  await open();
  expect(screen.getByLabelText(/Semana 1/)).toHaveValue('50');
  release();
  await waitFor(() => expect(screen.getByLabelText(/Semana 1/)).toHaveValue('50'));
});

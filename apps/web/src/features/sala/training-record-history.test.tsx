import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MonthlyRoutineHistory, RoutineDayWeightHistory, TrainingRecordHistory } from './training-record-history';
import type { TrainingHistoryApi } from './training-record-api';

export const savedTraining = { id: 'record', routineId: 'routine', routineDayId: 'day', date: '2026-10-26', month: null, weekNumber: null, dayName: 'Fuerza', dayPosition: 1, createdAt: '2026-10-26T10:00:00Z', updatedAt: '2026-10-26T10:00:00Z', exercises: [{ id: 'saved-entry', routineExerciseId: 'source', exerciseDefinitionId: 'definition', exerciseName: 'Press de banca', blockPosition: null, position: 1, series: '3', repetitions: '10', duration: null, load: '30 kg', rest: '60 s', notes: null, weightKg: '32.5' }, { id: 'saved-entry-2', routineExerciseId: 'source2', exerciseDefinitionId: 'definition2', exerciseName: 'Remo', blockPosition: null, position: 2, series: null, repetitions: null, duration: '30 s', load: null, rest: null, notes: null, weightKg: null }] };
function renderHistory(editable = false, record = savedTraining) {
  const api = { list: vi.fn<TrainingHistoryApi['list']>().mockResolvedValue({ data: [record], meta: { page: 1, pageSize: 1, total: 2, totalPages: 2 } }), detail: vi.fn<TrainingHistoryApi['detail']>().mockResolvedValue(record) };
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TrainingRecordHistory api={api} queryKey={['training-test']} editable={editable}/></QueryClientProvider>);
  return api;
}
afterEach(cleanup);
it('loads a paginated list, opens details only on demand and closes in place for staff', async () => {
  const api = renderHistory(); await screen.findByText('Registro anterior · 26/10/2026'); expect(api.detail).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Ver detalle del/ }));
  expect(await screen.findByText('Press de banca')).toBeInTheDocument(); expect(api.detail).toHaveBeenCalledWith('record'); expect(screen.getByText('30 kg')).toBeInTheDocument(); expect(screen.getByText('32,5 kg')).toBeInTheDocument(); expect(screen.getByText('Sin registro')).toBeInTheDocument(); expect(screen.getByText('Tiempo 30 s')).toBeInTheDocument(); expect(screen.getByText('3 series · 10 rep. · Descanso 60 s')).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument(); expect(screen.queryByText('Editar registro')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Cerrar detalle del/ })); expect(screen.queryByText('Press de banca')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' })); await waitFor(() => expect(api.list).toHaveBeenCalledWith(2));
});
it('offers correction only to the Portal owner', async () => {
  renderHistory(true); fireEvent.click(await screen.findByRole('button', { name: /Ver detalle del/ }));
  expect(await screen.findByRole('link', { name: 'Editar registro' })).toHaveAttribute('href', '/portal/sala/entrenamientos/registrar?recordId=record');
});
it('renders grouping exclusively from the historical snapshot', async () => {
  const api = renderHistory(); api.detail.mockResolvedValue({ ...savedTraining, exercises: savedTraining.exercises.map((e, i) => ({ ...e, blockPosition: 1, series: '3', repetitions: i ? null : '8+8', duration: i ? '30' : null, load: i ? null : '30', notes: 'Observación sintética' })) });
  fireEvent.click(await screen.findByRole('button', { name: /Ver detalle del/ }));
  expect(await screen.findByText('Bloque A — 3 series')).toBeInTheDocument();
  expect(screen.getByText('8+8 rep.')).toBeInTheDocument(); expect(screen.getByText('Tiempo 30 seg.')).toBeInTheDocument();
  expect(screen.queryByText(/Descanso/)).not.toBeInTheDocument(); expect(screen.getAllByText('Observación sintética')).toHaveLength(2);
  expect(screen.getByText('A1 — Press de banca')).toBeInTheDocument(); expect(screen.getByText('A2 — Remo')).toBeInTheDocument();
  expect(screen.getByText('32,5 kg')).toBeInTheDocument(); expect(screen.getByText('30 kg')).toBeInTheDocument();
});

it.each(['2026-10-19T12:00:00Z', '2026-10-26T12:00:00Z', '2026-11-03T12:00:00Z'])('shows a weekly period regardless of creation date %s', async createdAt => {
  renderHistory(false, { ...savedTraining, createdAt });
  expect(await screen.findByText('Registro anterior · 26/10/2026')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Ver detalle del período Registro anterior · 26/10/2026 — Fuerza' })).toBeInTheDocument();
});

it('labels monthly records without inventing a calendar range', async () => {
  renderHistory(true, { ...savedTraining, date: null, month: '2026-11', weekNumber: 3 } as unknown as typeof savedTraining);
  expect(await screen.findByText('noviembre de 2026 · Semana 3')).toBeInTheDocument();
  expect(screen.queryByText(/26\/10/)).not.toBeInTheDocument();
});

it('separates retired occurrences while retaining all six historical weights', async () => {
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0,7);
  const saved = { ...savedTraining, date: null, month, weekNumber: 1 };
  const api = { list: vi.fn(), detail: vi.fn(), month: vi.fn().mockResolvedValue([saved]) };
  const routine = { id: saved.routineId, personId: 'person', salaParticipationId: 'participation', status: 'ACTIVE' as const, version: 3, effectiveFrom: month + '-01', effectiveUntil: null, days: [{ id: saved.routineDayId, position: 1, name: 'Fuerza', exercises: [{ id: 'new-occurrence', exerciseDefinitionId: 'catalog', exerciseName: 'Nuevo' }] }] };
  render(<QueryClientProvider client={new QueryClient()}><MonthlyRoutineHistory routine={routine} api={api}/></QueryClientProvider>);
  expect(await screen.findByText('Ejercicios retirados')).toBeInTheDocument();
  expect(screen.getByText('Press de banca')).toBeInTheDocument();
  expect(screen.getByText('32,5 kg')).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});

it.each([4, 5, 6])('shows four weeks by default and expands for historical week %s only in its month', async week => {
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
  const record = { ...savedTraining, date: null, month, weekNumber: week };
  const api = { list: vi.fn(), detail: vi.fn(), month: vi.fn().mockImplementation(async value => value === month ? [record] : []) };
  const routine = { id: record.routineId, personId: 'person', salaParticipationId: 'participation', status: 'HISTORICAL' as const, version: 3, effectiveFrom: month + '-01', effectiveUntil: null, days: [{ id: record.routineDayId, position: 1, name: 'Fuerza', exercises: [] }] };
  render(<QueryClientProvider client={new QueryClient()}><MonthlyRoutineHistory routine={routine} api={api}/></QueryClientProvider>);
  expect(await screen.findByText('32,5 kg')).toBeInTheDocument();
  expect(screen.getAllByRole('columnheader')).toHaveLength(week + 2);
  expect(screen.getByText('Ejercicios retirados')).toHaveAttribute('colspan', String(week + 1));
  fireEvent.click(screen.getByRole('button', { name: 'Mes anterior de pesos' }));
  await waitFor(() => expect(screen.getAllByRole('columnheader')).toHaveLength(5));
  expect(screen.queryByText('S5')).not.toBeInTheDocument();
  expect(screen.queryByText('S6')).not.toBeInTheDocument();
});

it('shows routine weeks and retired weights with no month or invented training date', async () => {
  const api = vi.fn().mockResolvedValue([
    { id: 'current', exerciseName: 'Press', retired: false, weights: ['0', null, '22', '24'] },
    { id: 'retired', exerciseName: 'Remo', retired: true, weights: [null, '34.5', null, null] },
  ]);
  render(<QueryClientProvider client={new QueryClient()}><RoutineDayWeightHistory
    routineId="version-3" day={{ id: 'day-1', name: 'Fuerza', position: 1 }}
    api={api} queryKey={['routine-weight-test', 'version-3', 'day-1']}
  /></QueryClientProvider>);
  await screen.findByRole('table', { name: 'Pesos de Fuerza' });
  expect(api).toHaveBeenCalledWith('version-3', 'day-1', expect.any(AbortSignal));
  expect(screen.getByText('0 kg')).toBeVisible();
  expect(screen.getByText('Ejercicios retirados')).toBeVisible();
  expect(screen.getByText('34,5 kg')).toBeVisible();
  expect(screen.getByRole('columnheader', { name: 'Semana 4' })).toBeVisible();
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
});

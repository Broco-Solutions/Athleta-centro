import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, cleanup } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import TrainingHistoryPage from './page';
vi.mock('next/navigation', () => ({ usePathname: () => '/portal/sala/entrenamientos' }));
const nativeFetch = globalThis.fetch;
const server = setupServer(http.get('http://localhost:3000/api/portal/auth/session', () => HttpResponse.json({ data: { csrfToken: 'csrf' } })), http.get('http://localhost:3000/api/portal/sala/training-records', () => HttpResponse.json({ data: [], meta: { page: 1, pageSize: 20, total: 0, totalPages: 0 } })));
beforeAll(() => { globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => nativeFetch(typeof input === 'string' && input.startsWith('/') ? new URL(input, 'http://localhost:3000') : input, init)) as typeof fetch; server.listen({ onUnhandledRequest: 'error' }); });
afterEach(() => { cleanup(); server.resetHandlers(); }); afterAll(() => { server.close(); globalThis.fetch = nativeFetch; });
it('shows the empty personal history without requiring an active routine', async () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TrainingHistoryPage/></QueryClientProvider>);
  expect(await screen.findByText('Todavía no registraste entrenamientos.')).toBeInTheDocument(); expect(screen.getByRole('heading', { name: 'Mis entrenamientos' })).toBeInTheDocument();
});

it('lets the alumno select an archived routine and see its saved slots independently', async () => {
  const base = 'http://localhost:3000/api/portal/sala';
  const routines = [1, 2].map(version => ({
    id: `routine-${version}`, version, effectiveFrom: version === 1 ? '2026-11-17' : '2026-12-02',
    days: [{ id: `day-${version}`, name: 'Fuerza', position: 1 }],
  }));
  server.use(
    http.get(`${base}/training-context`, () => HttpResponse.json({ data: { today: '2026-12-02', routine: routines[1], routines } })),
    http.get(`${base}/routines/:id/days/:dayId/weights`, ({ params }) => HttpResponse.json({ data: [
      { id: 'occurrence', exerciseName: 'Sentadilla', retired: false, weights: [params.id === 'routine-1' ? '22' : '30', null, null, null] },
    ] })),
  );
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TrainingHistoryPage/></QueryClientProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Pesos por rutina' }));
  expect(await screen.findByText('30 kg')).toBeVisible();
  fireEvent.change(screen.getByRole('combobox', { name: 'Rutina' }), { target: { value: 'routine-1' } });
  expect(await screen.findByText('22 kg')).toBeVisible();
  expect(screen.queryByText('30 kg')).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Historial de entrenamientos' })).toBeVisible();
});

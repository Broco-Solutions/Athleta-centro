'use client';
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@athleta/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { savePortalRoutineWeights, createPortalTrainingRecord, getPortalTrainingContext, type TrainingContextDto, type RoutineWeightChangeDto, type TrainingRoutineDayDto, type TrainingWeightDto } from '@athleta/api-client';
import { portalFetch } from '../../app/portal/portal-ui';
import { RoutineTrainingWeightsForm, TrainingWeightsForm } from './training-weights-form';
import { TrainingRequestError, portalRoutineWeights, portalRoutineWeightsKey, trainingDate, trainingResponse } from './training-record-api';

const linkClass = 'inline-flex min-h-11 items-center rounded-md border bg-white px-3 text-sm font-medium';
export function Saved(): React.JSX.Element {
  return <div className="space-y-4"><p role="status">Entrenamiento guardado correctamente.</p><div className="flex flex-wrap gap-3"><Link className={linkClass} href="/portal/sala/entrenamientos">Ver mi historial</Link><Link className={linkClass} href="/portal">Volver al inicio</Link></div></div>;
}
export function SaveError({ error }: { error: Error | null }): React.JSX.Element | null {
  if (!error) return null;
  return <div role="alert" className="space-y-2 text-sm"><p>{error.message}</p>{error instanceof TrainingRequestError && error.code === 'TRAINING_DUPLICATE' && error.recordId ? <Link className={linkClass} href={`/portal/sala/entrenamientos/registrar?recordId=${error.recordId}`}>Abrir registro existente</Link> : null}{error instanceof TrainingRequestError && error.code === 'TRAINING_ROUTINE_CHANGED' ? <Link className={linkClass} href="/portal/sala/rutina">Revisar rutina activa</Link> : null}</div>;
}
export function useTrainingSave() {
  const client = useQueryClient();
  const session = useQuery({ queryKey: ['portal', 'session'], queryFn: () => portalFetch<{ csrfToken: string }>('auth/session') });
  const options = () => { if (!session.data?.csrfToken) throw new Error('No pudimos validar tu sesión. Intentá nuevamente.'); return { credentials: 'include' as const, headers: { 'x-csrf-token': session.data.csrfToken } }; };
  const refresh = async () => { await Promise.all([client.invalidateQueries({ queryKey: ['portal', 'training-records'] }), client.invalidateQueries({ queryKey: ['portal', 'training-context'], predicate: query => query.queryKey[2] !== 'initial' }), client.invalidateQueries({ queryKey: ['sala-training-records'] })]); };
  return { options, refresh, session };
}
export function RoutineTraining({ routineId, day, editable, onDirtyChange, onPendingChange }: {
  routineId: string; day: TrainingRoutineDayDto; editable: boolean;
  onDirtyChange: (dirty: boolean) => void; onPendingChange: (pending: boolean) => void;
}): React.JSX.Element {
  const client = useQueryClient();
  const { options, session } = useTrainingSave();
  const queryKey = portalRoutineWeightsKey(routineId, day.id);
  const weights = useQuery({
    queryKey,
    queryFn: ({ signal }) => portalRoutineWeights(routineId, day.id, signal),
  });
  const mutation = useMutation({
    mutationFn: async (changes: RoutineWeightChangeDto[]) => {
      try {
        return trainingResponse(await savePortalRoutineWeights(routineId, day.id, { changes }, options())).data;
      } catch (error) {
        if (error instanceof TrainingRequestError) throw error;
        throw new Error('No pudimos guardar los pesos. Revisá la conexión e intentá nuevamente.');
      }
    },
    onSuccess: async saved => {
      await client.cancelQueries({ queryKey, exact: true });
      client.setQueryData(queryKey, saved);
    },
  });
  useEffect(() => { onPendingChange(mutation.isPending); }, [mutation.isPending, onPendingChange]);
  if (!weights.data) {
    if (weights.isError) return <div role="alert"><p>No pudimos cargar los pesos de la rutina.</p><Button variant="secondary" onClick={() => void weights.refetch()}>Reintentar</Button></div>;
    return <p role="status">Cargando pesos de la rutina…</p>;
  }
  return <RoutineTrainingWeightsForm
    exercises={day.exercises} rows={weights.data} editable={editable}
    pending={mutation.isPending || (editable && !session.data?.csrfToken)}
    saved={mutation.isSuccess} onDirtyChange={onDirtyChange}
    onSave={changes => mutation.mutateAsync(changes)}
  >
    {weights.isRefetchError ? <p role="alert">No pudimos actualizar los pesos guardados.</p> : null}
    <SaveError error={mutation.error}/>
  </RoutineTrainingWeightsForm>;
}

export function NewTraining({ initial, selectedDay }: { initial: TrainingContextDto; selectedDay: string | null }): React.JSX.Element {
  const [routine] = useState(initial.routine);
  const [date, setDate] = useState(initial.today);
  const [dayId, setDayId] = useState(selectedDay ?? routine?.days[0]?.id ?? '');
  const { options, refresh, session } = useTrainingSave();
  const previous = useQuery({ queryKey: ['portal', 'training-context', date], queryFn: async () => trainingResponse(await getPortalTrainingContext({ date }, { credentials: 'include' })).data, enabled: Boolean(routine) && /^\d{4}-\d{2}-\d{2}$/.test(date) });
  const mutation = useMutation({ mutationFn: async (exercises: TrainingWeightDto[]) => {
    if (!routine || date > initial.today || date < routine.effectiveFrom) throw new Error('Elegí una fecha entre la asignación de esta rutina y hoy.');
    return trainingResponse(await createPortalTrainingRecord({ routineId: routine.id, routineDayId: dayId, date, exercises }, options()));
  }, onSuccess: refresh });
  if (mutation.isSuccess) return <Saved/>;
  if (!routine) return <p>No hay una rutina activa.</p>;
  const day = routine.days.find(entry => entry.id === dayId);
  const latest = previous.data?.routine?.id === routine.id ? previous.data.routine.days.find(entry => entry.id === dayId) : null;
  const exercises = day?.exercises.map(exercise => ({ ...exercise, lastWeightKg: latest?.exercises.find(entry => entry.id === exercise.id)?.lastWeightKg ?? null })) ?? [];
  return <div className="space-y-5">
    <div className="grid gap-4 sm:grid-cols-2"><label className="text-sm font-medium">Fecha del entrenamiento<input className="mt-2 block min-h-11 w-full rounded-md border bg-white px-3 text-base" type="date" min={routine.effectiveFrom} max={initial.today} value={date} disabled={mutation.isPending} onChange={event => setDate(event.target.value)}/></label>
      <label className="text-sm font-medium">Día de la rutina<select className="mt-2 block min-h-11 w-full rounded-md border bg-white px-3 text-base" value={dayId} disabled={mutation.isPending} onChange={event => setDayId(event.target.value)}><option value="">Seleccioná un día</option>{routine.days.map(entry => <option key={entry.id} value={entry.id}>{entry.name || `Día ${entry.position}`}</option>)}</select></label></div>
    <p className="text-sm text-muted-foreground">Podés registrar desde el {trainingDate(routine.effectiveFrom)} hasta hoy.</p>
    {previous.isError ? <p className="text-sm">No pudimos consultar los últimos pesos. Podés ingresar los utilizados.</p> : null}
    {day ? <TrainingWeightsForm key={day.id} exercises={exercises} pending={mutation.isPending || !session.data?.csrfToken} onSave={async weights => { try { await mutation.mutateAsync(weights); } catch { /* Preserve entered values. */ } }}><SaveError error={mutation.error}/></TrainingWeightsForm> : <p>Seleccioná un día de tu rutina.</p>}
  </div>;
}

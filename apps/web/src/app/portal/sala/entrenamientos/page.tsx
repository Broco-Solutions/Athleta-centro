'use client';
import React, { useId, useState } from 'react';
import Link from 'next/link';
import { getPortalTrainingContext } from '@athleta/api-client';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@athleta/ui';
import { PortalFrame } from '../../portal-ui';
import { RoutineDayWeightHistory, TrainingRecordHistory } from '../../../../features/sala/training-record-history';
import { portalRoutineWeights, portalRoutineWeightsKey, portalTrainingApi, trainingResponse } from '../../../../features/sala/training-record-api';

function RoutineWeightHistory(): React.JSX.Element {
  const routineSelect = useId();
  const daySelect = useId();
  const [routineId, setRoutineId] = useState('');
  const [dayId, setDayId] = useState('');
  const context = useQuery({
    queryKey: ['portal', 'training-context', 'routine'],
    queryFn: async () => trainingResponse(await getPortalTrainingContext(undefined, { credentials: 'include' })).data,
  });
  if (context.isPending) return <p role="status">Cargando rutinas…</p>;
  if (context.isError) return <div role="alert"><p>No pudimos cargar las rutinas.</p><Button variant="secondary" onClick={() => void context.refetch()}>Reintentar</Button></div>;
  const routines = context.data.routines.filter(routine => routine.effectiveFrom <= context.data.today).toSorted((left, right) => right.version - left.version);
  const routine = routines.find(routine => routine.id === routineId)
    ?? routines.find(routine => routine.id === context.data.routine?.id)
    ?? routines[0];
  if (!routine) return <p className="text-sm text-muted-foreground">Todavía no tenés rutinas para consultar.</p>;
  const day = routine.days.find(day => day.id === dayId) ?? routine.days[0];
  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="min-w-0 text-sm">
        <label htmlFor={routineSelect} className="font-medium">Rutina</label>
        <select id={routineSelect} value={routine.id} onChange={event => { setRoutineId(event.target.value); setDayId(''); }} className="mt-1 block min-h-11 w-full rounded-md border bg-white px-2">
          {routines.map(routine => <option key={routine.id} value={routine.id}>Rutina {routine.version}</option>)}
        </select>
      </div>
      {day ? <div className="min-w-0 text-sm">
        <label htmlFor={daySelect} className="font-medium">Día</label>
        <select id={daySelect} value={day.id} onChange={event => setDayId(event.target.value)} className="mt-1 block min-h-11 w-full rounded-md border bg-white px-2">
          {routine.days.map(day => <option key={day.id} value={day.id}>{day.name || `Día ${day.position}`}</option>)}
        </select>
      </div> : null}
    </div>
    {day ? <RoutineDayWeightHistory routineId={routine.id} day={day} api={portalRoutineWeights} queryKey={portalRoutineWeightsKey(routine.id, day.id)}/> : null}
  </div>;
}

export default function TrainingHistoryPage(): React.JSX.Element {
  const [showWeights, setShowWeights] = useState(false);
  return <PortalFrame title="Mis entrenamientos" backToHome><div className="max-w-4xl">
    <Link className="inline-flex min-h-11 items-center rounded-md border bg-white px-3 text-sm font-medium" href="/portal/sala/rutina">Ver rutina</Link>
    <section className="mt-4 space-y-3 rounded-md border bg-white p-4" aria-label="Pesos por rutina">
      <Button variant="secondary" aria-expanded={showWeights} onClick={() => setShowWeights(!showWeights)}>Pesos por rutina</Button>
      {showWeights ? <RoutineWeightHistory/> : null}
    </section>
    <TrainingRecordHistory api={portalTrainingApi} queryKey={['portal', 'training-records']} editable/>
  </div></PortalFrame>;
}

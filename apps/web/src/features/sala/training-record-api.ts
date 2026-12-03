import { listPersonTrainingRecordsMonth, getPortalRoutineWeights, getPersonRoutineWeights, listPortalTrainingRecords, getPortalTrainingRecord, listPersonTrainingRecords, getPersonTrainingRecord, type RoutineExerciseWeightsDto, type TrainingRecordListEnvelopeDto, type TrainingRecordDetailDto } from '@athleta/api-client';

export class TrainingRequestError extends Error {
  constructor(message: string, public readonly code?: string, public readonly recordId?: string) { super(message); }
}
export function trainingResponse<T>(response: { status: number; data: T }): T {
  if (response.status >= 200 && response.status < 300) return response.data;
  const body = response.data as unknown as { message?: string; code?: string; details?: { recordId?: string } };
  throw new TrainingRequestError(body.message ?? 'No pudimos completar la operación. Intentá nuevamente.', body.code, body.details?.recordId);
}
export type TrainingHistoryApi = {
  routineWeights?: (routineId: string, dayId: string, signal: AbortSignal) => Promise<RoutineExerciseWeightsDto[]>;
  month?: (month: string) => Promise<TrainingRecordDetailDto[]>;
  list: (page: number) => Promise<TrainingRecordListEnvelopeDto>;
  detail: (id: string) => Promise<TrainingRecordDetailDto>;
};
export const portalTrainingApi: TrainingHistoryApi = {
  list: async page => trainingResponse(await listPortalTrainingRecords({ page, pageSize: 20 }, { credentials: 'include' })),
  detail: async id => trainingResponse(await getPortalTrainingRecord(id, { credentials: 'include' })).data,
};
export function personTrainingApi(personId: string): TrainingHistoryApi {
  return {
    routineWeights: async (routineId, dayId, signal) => trainingResponse(await getPersonRoutineWeights(personId, routineId, dayId, { credentials: 'include', signal })).data,
    month: async month => trainingResponse(await listPersonTrainingRecordsMonth(personId, { month }, { credentials: 'include' })).data,
    list: async page => trainingResponse(await listPersonTrainingRecords(personId, { page, pageSize: 20 }, { credentials: 'include' })),
    detail: async id => trainingResponse(await getPersonTrainingRecord(personId, id, { credentials: 'include' })).data,
  };
}
export const trainingDate = (date: string): string => date.split('-').reverse().join('/');
export const trainingWeight = (weight: string | null): string => weight === null ? 'Sin registro' : `${weight.replace('.', ',')} kg`;

export const portalRoutineWeightsKey = (routineId: string, dayId: string) => ['portal', 'routine-weights', routineId, dayId] as const;
export const portalRoutineWeights = async (routineId: string, dayId: string, signal: AbortSignal): Promise<RoutineExerciseWeightsDto[]> =>
  trainingResponse(await getPortalRoutineWeights(routineId, dayId, { credentials: 'include', signal })).data;

import { ApiExtraModels, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMinSize, ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsDateString, IsInt, IsOptional, IsUUID, Matches, Max, Min, ValidateNested } from 'class-validator';

export const TRAINING_WEIGHT_PATTERN = /^\d{1,35}(?:[.,]\d{1,30})?$/;
export class TrainingWeightDto {
  @ApiProperty({ type: String, format: 'uuid', description: 'Routine entry ID on creation; saved training entry ID on correction' })
  @IsUUID() id!: string;
  @ApiProperty({ type: String, nullable: true, example: '32.5', description: 'Kilograms; null means no weight recorded. Up to 35 integer and 30 fractional digits.' })
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim().replace(',', '.') : value)
  @IsOptional() @Matches(TRAINING_WEIGHT_PATTERN) weightKg!: string | null;
}
export class CorrectTrainingRecordDto {
  @ApiProperty({ type: () => [TrainingWeightDto] })
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => TrainingWeightDto) exercises!: TrainingWeightDto[];
}
export class CreateTrainingRecordDto extends CorrectTrainingRecordDto {
  @ApiProperty({ type: String, format: 'uuid' }) @IsUUID() routineId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) @IsUUID() routineDayId!: string;
  @ApiProperty({ type: String, format: 'date' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) date!: string;
  @ApiPropertyOptional({ type: Boolean, description: 'Allows future week references for portal weekly training only.' }) @IsOptional() @IsBoolean() allowFuture?: boolean;
}
export class MonthlyTrainingWeekDto extends CorrectTrainingRecordDto {
  @ApiProperty({ type: Number, minimum: 1, maximum: 4 }) @IsInt() @Min(1) @Max(4) weekNumber!: number;
}
export class SaveMonthlyTrainingWeightsDto {
  @ApiProperty({ type: String, format: 'uuid' }) @IsUUID() routineId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) @IsUUID() routineDayId!: string;
  @ApiProperty({ type: String, example: '2026-11' }) @Matches(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/) month!: string;
  @ApiProperty({ type: () => [MonthlyTrainingWeekDto], minItems: 4, maxItems: 4 })
  @IsArray() @ArrayMinSize(4) @ArrayMaxSize(4) @ArrayUnique((week: MonthlyTrainingWeekDto) => week.weekNumber)
  @ValidateNested({ each: true }) @Type(() => MonthlyTrainingWeekDto) weeks!: MonthlyTrainingWeekDto[];
}
export class RoutineWeightChangeDto extends TrainingWeightDto {
  @ApiProperty({ type: Number, minimum: 1, maximum: 4 }) @IsInt() @Min(1) @Max(4) weekNumber!: number;
  @ApiProperty({ type: String, nullable: true, description: 'Saved value when the slot was read' })
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim().replace(',', '.') : value)
  @IsOptional() @Matches(TRAINING_WEIGHT_PATTERN) previousWeightKg!: string | null;
}
export class SaveRoutineWeightsDto {
  @ApiProperty({ type: () => [RoutineWeightChangeDto], minItems: 1 })
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => RoutineWeightChangeDto)
  changes!: RoutineWeightChangeDto[];
}
export class RoutineExerciseWeightsDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String }) exerciseName!: string;
  @ApiProperty({ type: Boolean }) retired!: boolean;
  @ApiProperty({ type: 'array', items: { type: 'string', nullable: true }, minItems: 4, maxItems: 4 })
  weights!: (string | null)[];
}
export class RoutineDayWeightsEnvelopeDto {
  @ApiProperty({ type: () => [RoutineExerciseWeightsDto] }) data!: RoutineExerciseWeightsDto[];
}
export class TrainingMonthQueryDto {
  @ApiProperty({ type: String, pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$', example: '2026-10' })
  @Matches(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/) month!: string;
}
export class TrainingRecordMonthEnvelopeDto {
  @ApiProperty({ type: () => [TrainingRecordDetailDto] }) data!: TrainingRecordDetailDto[];
}
export class TrainingRecordQueryDto {
  @ApiPropertyOptional({ type: Number, default: 1, minimum: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional({ type: Number, default: 20, minimum: 1, maximum: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) pageSize = 20;
}
export class TrainingContextQueryDto {
  @ApiPropertyOptional({ type: String, format: 'date', description: 'Show the latest previously saved weights up to this date; defaults to operational today' })
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) date?: string;
}
export class TrainingExerciseSnapshotDto {
  @ApiProperty({ type: Number, nullable: true }) blockPosition!: number | null;
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) exerciseDefinitionId!: string;
  @ApiProperty({ type: String }) exerciseName!: string;
  @ApiProperty({ type: Number }) position!: number;
  @ApiProperty({ type: String, nullable: true }) series!: string | null;
  @ApiProperty({ type: String, nullable: true }) repetitions!: string | null;
  @ApiProperty({ type: String, nullable: true }) duration!: string | null;
  @ApiProperty({ type: String, nullable: true }) load!: string | null;
  @ApiProperty({ type: String, nullable: true }) rest!: string | null;
  @ApiProperty({ type: String, nullable: true }) notes!: string | null;
}
export class TrainingRecordExerciseDto extends TrainingExerciseSnapshotDto {
  @ApiProperty({ type: String }) routineExerciseId!: string;
  @ApiProperty({ type: String, nullable: true }) weightKg!: string | null;
}
export class TrainingRecordSummaryDto {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) routineId!: string;
  @ApiProperty({ type: String }) routineDayId!: string;
  @ApiProperty({ type: String, format: 'date', nullable: true }) date!: string | null;
  @ApiProperty({ type: String, nullable: true }) month!: string | null;
  @ApiProperty({ type: Number, nullable: true }) weekNumber!: number | null;
  @ApiProperty({ type: String, nullable: true }) dayName!: string | null;
  @ApiProperty({ type: Number }) dayPosition!: number;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: string;
}
export class TrainingRecordDetailDto extends TrainingRecordSummaryDto {
  @ApiProperty({ type: () => [TrainingRecordExerciseDto] }) exercises!: TrainingRecordExerciseDto[];
}
export class TrainingRecordEnvelopeDto { @ApiProperty({ type: () => TrainingRecordDetailDto }) data!: TrainingRecordDetailDto; }
export class TrainingPageMetaDto {
  @ApiProperty({ type: Number }) page!: number;
  @ApiProperty({ type: Number }) pageSize!: number;
  @ApiProperty({ type: Number }) total!: number;
  @ApiProperty({ type: Number }) totalPages!: number;
}
export class TrainingRecordListEnvelopeDto {
  @ApiProperty({ type: () => [TrainingRecordSummaryDto] }) data!: TrainingRecordSummaryDto[];
  @ApiProperty({ type: () => TrainingPageMetaDto }) meta!: TrainingPageMetaDto;
}
export class TrainingRoutineExerciseDto extends TrainingExerciseSnapshotDto {
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Enlace explicativo actual del catálogo' })
  youtubeVideoUrl?: string | null;
}

export class TrainingContextExerciseDto extends TrainingRoutineExerciseDto {
  @ApiProperty({ type: String, nullable: true }) lastWeightKg!: string | null;
}
export class TrainingContextDayDto {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String, nullable: true }) name!: string | null;
  @ApiProperty({ type: Number }) position!: number;
  @ApiProperty({ type: () => [TrainingContextExerciseDto] }) exercises!: TrainingContextExerciseDto[];
}
export class TrainingContextRoutineDto {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String, format: 'date' }) createdOn!: string;
  @ApiProperty({ type: String, format: 'date' }) effectiveFrom!: string;
  @ApiProperty({ type: () => [TrainingContextDayDto] }) days!: TrainingContextDayDto[];
}
export class TrainingRoutineDayDto {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String, nullable: true }) name!: string | null;
  @ApiProperty({ type: Number }) position!: number;
  @ApiProperty({ type: () => [TrainingRoutineExerciseDto] }) exercises!: TrainingRoutineExerciseDto[];
}
export class TrainingRoutineVersionDto {
  @ApiProperty({ type: String }) id!: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) onlineStudentId?: string | null;
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ enum: ['ACTIVE', 'HISTORICAL', 'SCHEDULED'] }) status!: 'ACTIVE' | 'HISTORICAL' | 'SCHEDULED';
  @ApiProperty({ type: String, format: 'date' }) effectiveFrom!: string;
  @ApiProperty({ type: String, format: 'date', nullable: true }) effectiveUntil!: string | null;
  @ApiProperty({ type: String, format: 'date' }) createdOn!: string;
  @ApiProperty({ type: () => [TrainingRoutineDayDto] }) days!: TrainingRoutineDayDto[];
}
export class TrainingContextDto {
  @ApiProperty({ type: () => [TrainingRoutineVersionDto] }) routines!: TrainingRoutineVersionDto[];
  @ApiProperty({ type: String, format: 'date' }) today!: string;
  @ApiProperty({ type: () => TrainingContextRoutineDto, nullable: true }) routine!: TrainingContextRoutineDto | null;
}
// Keep the snapshot schema exported for existing generated-client consumers.
@ApiExtraModels(TrainingExerciseSnapshotDto)
export class TrainingContextEnvelopeDto { @ApiProperty({ type: () => TrainingContextDto }) data!: TrainingContextDto; }

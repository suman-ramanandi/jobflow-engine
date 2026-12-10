import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { LIMITS } from '@jobflow/shared';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class ScheduleJobOptionsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(LIMITS.maxPriority)
  priority?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(LIMITS.maxAttempts)
  attempts?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(LIMITS.maxTimeoutMs)
  timeoutMs?: number;
}

export class CreateScheduleDto {
  @ApiProperty()
  @IsUUID()
  queueId!: string;

  @ApiProperty({ example: 'nightly-report' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @ApiProperty({ example: 'generate-report' })
  @Matches(/^[\w.:-]+$/)
  @MaxLength(128)
  jobName!: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  payload?: Record<string, unknown>;

  @ApiPropertyOptional({
    example: '0 2 * * *',
    description: 'Recurring schedule. Use this or runAt.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  cronExpression?: string;

  @ApiPropertyOptional({ description: 'One-time schedule. Use this or cronExpression.' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  runAt?: Date;

  @ApiPropertyOptional({ example: 'Europe/Berlin', default: 'UTC' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({ type: ScheduleJobOptionsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ScheduleJobOptionsDto)
  jobOptions?: ScheduleJobOptionsDto;
}

export class UpdateScheduleDto extends PartialType(
  OmitType(CreateScheduleDto, ['queueId'] as const),
) {}

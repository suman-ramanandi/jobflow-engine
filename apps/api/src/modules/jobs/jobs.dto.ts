import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { JobStatus } from '@jobflow/db';
import { LIMITS } from '@jobflow/shared';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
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
import { CursorQuery } from '../../common/http/pagination.dto';

export class BackoffOptionsDto {
  @ApiPropertyOptional({ enum: ['fixed', 'exponential', 'custom'] })
  @IsOptional()
  @IsIn(['fixed', 'exponential', 'custom'])
  type?: 'fixed' | 'exponential' | 'custom';

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(LIMITS.maxDelayMs)
  delayMs?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(LIMITS.maxDelayMs)
  maxDelayMs?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  jitter?: number;

  @ApiPropertyOptional({ type: [Number] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LIMITS.maxAttempts)
  @IsInt({ each: true })
  @Min(0, { each: true })
  customDelaysMs?: number[];
}

export class JobOptionsDto {
  @ApiPropertyOptional({ minimum: 0, maximum: 100, description: 'Higher runs sooner', default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(LIMITS.maxPriority)
  priority?: number;

  @ApiPropertyOptional({ description: 'Total attempts including the first run' })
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

  @ApiPropertyOptional({ description: 'Delay before the job becomes runnable' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(LIMITS.maxDelayMs)
  delayMs?: number;

  @ApiPropertyOptional({ description: 'Absolute time to run at; overrides delayMs' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  runAt?: Date;

  @ApiPropertyOptional({ type: BackoffOptionsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => BackoffOptionsDto)
  backoff?: BackoffOptionsDto;
}

export class CreateJobDto {
  @ApiPropertyOptional({ description: 'Queue id. Either this or `queue` is required.' })
  @IsOptional()
  @IsUUID()
  queueId?: string;

  @ApiPropertyOptional({ description: 'Queue name, resolved within the application' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  queue?: string;

  @ApiPropertyOptional({ description: 'Needed with `queue` when authenticating as a user' })
  @IsOptional()
  @IsUUID()
  applicationId?: string;

  @ApiProperty({ example: 'send-welcome-email' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  @Matches(/^[\w.:-]+$/, { message: 'name may contain letters, digits, "_", ".", ":" and "-"' })
  name!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { email: 'user@example.com' },
  })
  @IsObject()
  payload!: Record<string, unknown>;

  @ApiPropertyOptional({ type: JobOptionsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => JobOptionsDto)
  options?: JobOptionsDto;

  @ApiPropertyOptional({ description: 'Also accepted as the Idempotency-Key header' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  idempotencyKey?: string;
}

const csv = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
    : value;

export class ListJobsQuery extends CursorQuery {
  @ApiPropertyOptional({ description: 'Comma-separated statuses', example: 'FAILED,RETRYING' })
  @IsOptional()
  @Transform(csv)
  @IsEnum(JobStatus, { each: true })
  status?: JobStatus[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  queueId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  applicationId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  scheduleId?: string;

  @ApiPropertyOptional({ description: 'Exact job name' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  name?: string;

  @ApiPropertyOptional({ description: 'Job id, or a substring of the job name' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  search?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  createdFrom?: Date;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  createdTo?: Date;
}

export class ChangePriorityDto {
  @ApiProperty({ minimum: 0, maximum: 100 })
  @IsInt()
  @Min(0)
  @Max(LIMITS.maxPriority)
  priority!: number;
}

export class RetryFailedDto {
  @ApiPropertyOptional({ description: 'Limit to one queue' })
  @IsOptional()
  @IsUUID()
  queueId?: string;

  @ApiPropertyOptional({ default: 500, maximum: 1000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  limit = 500;
}

export class BulkRetryDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID('all', { each: true })
  jobIds!: string[];
}

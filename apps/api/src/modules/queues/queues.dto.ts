import { ApiProperty, ApiPropertyOptional, PartialType, OmitType } from '@nestjs/swagger';
import { BackoffType } from '@jobflow/db';
import { LIMITS } from '@jobflow/shared';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateQueueDto {
  @ApiProperty()
  @IsUUID()
  applicationId!: string;

  @ApiProperty({ example: 'email', description: 'Unique within the application' })
  @Matches(/^[a-z0-9][a-z0-9._-]*$/, {
    message: 'name may contain lowercase letters, digits, ".", "_" and "-"',
  })
  @MaxLength(64)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ description: 'Max jobs running at once across all workers', default: 10 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(LIMITS.maxConcurrency)
  concurrency?: number;

  @ApiPropertyOptional({ description: 'Max jobs started per rateLimitDurationMs' })
  @IsOptional()
  @IsInt()
  @Min(1)
  rateLimitMax?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(3_600_000)
  rateLimitDurationMs?: number | null;

  @ApiPropertyOptional({ default: 3 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(LIMITS.maxAttempts)
  defaultMaxAttempts?: number;

  @ApiPropertyOptional({ enum: BackoffType, default: BackoffType.EXPONENTIAL })
  @IsOptional()
  @IsEnum(BackoffType)
  backoffType?: BackoffType;

  @ApiPropertyOptional({ default: 1000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(LIMITS.maxDelayMs)
  backoffDelayMs?: number;

  @ApiPropertyOptional({ default: 300000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(LIMITS.maxDelayMs)
  backoffMaxDelayMs?: number;

  @ApiPropertyOptional({
    default: 0.2,
    description: 'Random spread as a fraction of the delay (0-1)',
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  backoffJitter?: number;

  @ApiPropertyOptional({ type: [Number], description: 'Delay per attempt for CUSTOM backoff' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LIMITS.maxAttempts)
  @IsInt({ each: true })
  @Min(0, { each: true })
  backoffCustomDelaysMs?: number[];

  @ApiPropertyOptional({ default: 60000 })
  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(LIMITS.maxTimeoutMs)
  defaultTimeoutMs?: number;

  @ApiPropertyOptional({ default: 7 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  completedRetentionDays?: number;

  @ApiPropertyOptional({ default: 30 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  failedRetentionDays?: number;
}

export class UpdateQueueDto extends PartialType(
  OmitType(CreateQueueDto, ['applicationId', 'name'] as const),
) {}

export class ListQueuesQuery {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  applicationId?: string;
}

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, Schedule } from '@jobflow/db';
import { isValidCron, isValidTimezone, nextRunFor, ScheduleSync } from '@jobflow/shared';
import { AuditService } from '../../common/audit/audit.service';
import { tenantScope, type Principal } from '../../common/auth/principal';
import { PrismaService } from '../../infra/prisma.service';
import type { CreateScheduleDto, UpdateScheduleDto } from './schedules.dto';

@Injectable()
export class SchedulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: ScheduleSync,
    private readonly audit: AuditService,
  ) {}

  list(principal: Principal, queueId?: string) {
    return this.prisma.schedule.findMany({
      where: { ...tenantScope(principal), ...(queueId && { queueId }) },
      include: { queue: { select: { id: true, name: true } }, _count: { select: { jobs: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async get(principal: Principal, id: string) {
    const schedule = await this.prisma.schedule.findFirst({
      where: { ...tenantScope(principal), id },
      include: { queue: { select: { id: true, name: true } } },
    });
    if (!schedule) throw new NotFoundException('Schedule not found');
    return schedule;
  }

  runs(principal: Principal, id: string, limit = 50) {
    return this.prisma.job.findMany({
      where: { ...tenantScope(principal), scheduleId: id },
      select: {
        id: true,
        status: true,
        createdAt: true,
        startedAt: true,
        completedAt: true,
        failedAt: true,
        durationMs: true,
        errorMessage: true,
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }

  async create(principal: Principal, dto: CreateScheduleDto) {
    const queue = await this.prisma.queue.findFirst({
      where: { ...tenantScope(principal), id: dto.queueId },
    });
    if (!queue) throw new NotFoundException('Queue not found');

    const timing = validateTiming(
      dto.cronExpression ?? null,
      dto.runAt ?? null,
      dto.timezone ?? 'UTC',
    );
    const clash = await this.prisma.schedule.findUnique({
      where: { queueId_name: { queueId: queue.id, name: dto.name } },
    });
    if (clash)
      throw new ConflictException(`A schedule named "${dto.name}" already exists on this queue`);

    const schedule = await this.prisma.schedule.create({
      data: {
        organizationId: queue.organizationId,
        applicationId: queue.applicationId,
        queueId: queue.id,
        name: dto.name,
        jobName: dto.jobName,
        payload: (dto.payload ?? {}) as Prisma.InputJsonObject,
        jobOptions: (dto.jobOptions ?? {}) as Prisma.InputJsonObject,
        ...timing,
        nextRunAt: nextRunFor({ ...timing, isPaused: false }),
      },
    });
    await this.sync.apply(schedule);
    await this.audit.record(principal, {
      action: 'schedule.created',
      resourceType: 'schedule',
      resourceId: schedule.id,
      metadata: {
        cronExpression: schedule.cronExpression,
        runAt: schedule.runAt?.toISOString() ?? null,
      },
    });
    return schedule;
  }

  async update(principal: Principal, id: string, dto: UpdateScheduleDto) {
    const current = await this.get(principal, id);
    const switchingToCron = dto.cronExpression !== undefined;
    const switchingToOnce = dto.runAt !== undefined;
    const timing = validateTiming(
      switchingToOnce && !switchingToCron ? null : (dto.cronExpression ?? current.cronExpression),
      switchingToCron && !switchingToOnce ? null : (dto.runAt ?? current.runAt),
      dto.timezone ?? current.timezone,
    );

    const schedule = await this.prisma.schedule.update({
      where: { id },
      data: {
        name: dto.name,
        jobName: dto.jobName,
        payload: dto.payload as Prisma.InputJsonObject | undefined,
        jobOptions: dto.jobOptions as Prisma.InputJsonObject | undefined,
        ...timing,
        nextRunAt: nextRunFor({ ...timing, isPaused: current.isPaused }),
      },
    });
    await this.sync.apply(schedule);
    await this.audit.record(principal, {
      action: 'schedule.updated',
      resourceType: 'schedule',
      resourceId: id,
    });
    return schedule;
  }

  pause(principal: Principal, id: string) {
    return this.setPaused(principal, id, true);
  }

  resume(principal: Principal, id: string) {
    return this.setPaused(principal, id, false);
  }

  async remove(principal: Principal, id: string): Promise<void> {
    await this.get(principal, id);
    // Remove the trigger first: a tick that fires after the row is gone is ignored anyway.
    await this.sync.remove(id);
    await this.prisma.schedule.delete({ where: { id } });
    await this.audit.record(principal, {
      action: 'schedule.deleted',
      resourceType: 'schedule',
      resourceId: id,
    });
  }

  private async setPaused(principal: Principal, id: string, isPaused: boolean): Promise<Schedule> {
    const current = await this.get(principal, id);
    const schedule = await this.prisma.schedule.update({
      where: { id },
      data: { isPaused, nextRunAt: nextRunFor({ ...current, isPaused }) },
    });
    await this.sync.apply(schedule);
    await this.audit.record(principal, {
      action: isPaused ? 'schedule.paused' : 'schedule.resumed',
      resourceType: 'schedule',
      resourceId: id,
    });
    return schedule;
  }
}

function validateTiming(cronExpression: string | null, runAt: Date | null, timezone: string) {
  if (!isValidTimezone(timezone)) throw new BadRequestException(`Unknown timezone "${timezone}"`);
  if (Boolean(cronExpression) === Boolean(runAt)) {
    throw new BadRequestException('Set exactly one of cronExpression or runAt');
  }
  if (cronExpression && !isValidCron(cronExpression, timezone)) {
    throw new BadRequestException(`Invalid cron expression "${cronExpression}"`);
  }
  if (runAt && runAt.getTime() <= Date.now())
    throw new BadRequestException('runAt must be in the future');
  return { cronExpression, runAt, timezone };
}

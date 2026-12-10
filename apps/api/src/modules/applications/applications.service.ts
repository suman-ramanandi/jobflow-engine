import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BullQueueRegistry } from '@jobflow/shared';
import { AuditService } from '../../common/audit/audit.service';
import { tenantScope, type Principal } from '../../common/auth/principal';
import { slugify } from '../../common/slug';
import { PrismaService } from '../../infra/prisma.service';
import type { CreateApplicationDto, UpdateApplicationDto } from './applications.dto';

@Injectable()
export class ApplicationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly registry: BullQueueRegistry,
  ) {}

  list(principal: Principal) {
    return this.prisma.application.findMany({
      where: scope(principal),
      include: { _count: { select: { queues: true, apiKeys: { where: { revokedAt: null } } } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async get(principal: Principal, id: string) {
    const app = await this.prisma.application.findFirst({
      where: { ...scope(principal), id },
      include: { _count: { select: { queues: true, schedules: true } } },
    });
    if (!app) throw new NotFoundException('Application not found');
    return app;
  }

  async create(principal: Principal, dto: CreateApplicationDto) {
    const slug = dto.slug ?? slugify(dto.name);
    const clash = await this.prisma.application.findUnique({
      where: { organizationId_slug: { organizationId: principal.organizationId, slug } },
    });
    if (clash) throw new ConflictException(`An application with slug "${slug}" already exists`);

    const app = await this.prisma.application.create({
      data: {
        organizationId: principal.organizationId,
        name: dto.name,
        slug,
        description: dto.description,
      },
    });
    await this.audit.record(principal, {
      action: 'application.created',
      resourceType: 'application',
      resourceId: app.id,
      metadata: { name: app.name, slug },
    });
    return app;
  }

  async update(principal: Principal, id: string, dto: UpdateApplicationDto) {
    await this.get(principal, id);
    const app = await this.prisma.application.update({ where: { id }, data: dto });
    await this.audit.record(principal, {
      action: 'application.updated',
      resourceType: 'application',
      resourceId: id,
      metadata: { ...dto },
    });
    return app;
  }

  /**
   * Deleting an application deletes its queues and job history. Refuse while jobs are
   * running so a worker doesn't finish a job whose row has vanished underneath it.
   */
  async remove(principal: Principal, id: string): Promise<void> {
    const app = await this.get(principal, id);
    const active = await this.prisma.job.count({ where: { applicationId: id, status: 'ACTIVE' } });
    if (active > 0) {
      throw new ConflictException(
        `${active} job(s) are still running; pause the queues and retry once they finish`,
      );
    }

    const queues = await this.prisma.queue.findMany({
      where: { applicationId: id },
      select: { id: true },
    });
    await this.prisma.$transaction(async (tx) => {
      await tx.application.delete({ where: { id } });
      await this.audit.record(
        principal,
        {
          action: 'application.deleted',
          resourceType: 'application',
          resourceId: id,
          metadata: { name: app.name },
        },
        tx,
      );
    });
    await Promise.all(queues.map((q) => this.registry.drop(q.id)));
  }
}

function scope(principal: Principal) {
  const { organizationId, applicationId } = tenantScope(principal);
  return applicationId ? { organizationId, id: applicationId } : { organizationId };
}

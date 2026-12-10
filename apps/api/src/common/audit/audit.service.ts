import { Injectable } from '@nestjs/common';
import type { Prisma, TransactionClient } from '@jobflow/db';
import { PrismaService } from '../../infra/prisma.service';
import { actorOf, type Principal } from '../auth/principal';
import { currentRequest } from '../http/request-context';

export interface AuditEntry {
  action: string;
  resourceType: string;
  resourceId?: string;
  metadata?: Prisma.InputJsonObject;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /** Pass `tx` when the audited change runs in a transaction so both commit together. */
  async record(
    principal: Principal,
    entry: AuditEntry,
    tx: TransactionClient = this.prisma,
  ): Promise<void> {
    const request = currentRequest();
    await tx.auditLog.create({
      data: {
        organizationId: principal.organizationId,
        ...actorOf(principal),
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId,
        metadata: entry.metadata ?? {},
        ipAddress: request?.ipAddress,
        userAgent: request?.userAgent?.slice(0, 512),
        requestId: request?.requestId,
      },
    });
  }
}

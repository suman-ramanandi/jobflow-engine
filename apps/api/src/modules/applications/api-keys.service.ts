import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { generateApiKey } from '../../common/auth/api-key-crypto';
import type { UserPrincipal } from '../../common/auth/principal';
import { PrismaService } from '../../infra/prisma.service';

const publicFields = {
  id: true,
  name: true,
  prefix: true,
  applicationId: true,
  createdAt: true,
  lastUsedAt: true,
  expiresAt: true,
  revokedAt: true,
  createdBy: { select: { id: true, name: true } },
} as const;

@Injectable()
export class ApiKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(principal: UserPrincipal, applicationId: string) {
    await this.assertApplication(principal, applicationId);
    return this.prisma.apiKey.findMany({
      where: { organizationId: principal.organizationId, applicationId },
      select: publicFields,
      orderBy: { createdAt: 'desc' },
    });
  }

  /** The plain key is returned exactly once, here. */
  async create(principal: UserPrincipal, applicationId: string, name: string, expiresAt?: Date) {
    await this.assertApplication(principal, applicationId);
    const generated = generateApiKey();
    const record = await this.prisma.$transaction(async (tx) => {
      const record = await tx.apiKey.create({
        data: {
          organizationId: principal.organizationId,
          applicationId,
          name,
          prefix: generated.prefix,
          keyHash: generated.hash,
          expiresAt,
          createdById: principal.userId,
        },
        select: publicFields,
      });
      await this.audit.record(
        principal,
        {
          action: 'api_key.created',
          resourceType: 'api_key',
          resourceId: record.id,
          metadata: { applicationId, name },
        },
        tx,
      );
      return record;
    });
    return { ...record, key: generated.key };
  }

  async rotate(
    principal: UserPrincipal,
    applicationId: string,
    keyId: string,
    graceSeconds: number,
  ) {
    const existing = await this.findActive(principal, applicationId, keyId);
    const generated = generateApiKey();
    const now = Date.now();
    const oldKeyExpiry = new Date(now + graceSeconds * 1000);

    const record = await this.prisma.$transaction(async (tx) => {
      if (graceSeconds === 0) {
        await tx.apiKey.update({ where: { id: existing.id }, data: { revokedAt: new Date(now) } });
      } else {
        const keepUntil =
          existing.expiresAt && existing.expiresAt < oldKeyExpiry
            ? existing.expiresAt
            : oldKeyExpiry;
        await tx.apiKey.update({ where: { id: existing.id }, data: { expiresAt: keepUntil } });
      }
      const record = await tx.apiKey.create({
        data: {
          organizationId: principal.organizationId,
          applicationId,
          name: existing.name,
          prefix: generated.prefix,
          keyHash: generated.hash,
          expiresAt:
            existing.expiresAt && existing.expiresAt > oldKeyExpiry ? existing.expiresAt : null,
          createdById: principal.userId,
        },
        select: publicFields,
      });
      await this.audit.record(
        principal,
        {
          action: 'api_key.rotated',
          resourceType: 'api_key',
          resourceId: existing.id,
          metadata: { replacedBy: record.id, gracePeriodSeconds: graceSeconds },
        },
        tx,
      );
      return record;
    });
    return { ...record, key: generated.key };
  }

  async revoke(principal: UserPrincipal, applicationId: string, keyId: string): Promise<void> {
    const existing = await this.findActive(principal, applicationId, keyId);
    await this.prisma.$transaction(async (tx) => {
      await tx.apiKey.update({ where: { id: existing.id }, data: { revokedAt: new Date() } });
      await this.audit.record(
        principal,
        {
          action: 'api_key.revoked',
          resourceType: 'api_key',
          resourceId: existing.id,
          metadata: { applicationId },
        },
        tx,
      );
    });
  }

  private async findActive(principal: UserPrincipal, applicationId: string, keyId: string) {
    const key = await this.prisma.apiKey.findFirst({
      where: {
        id: keyId,
        applicationId,
        organizationId: principal.organizationId,
        revokedAt: null,
      },
    });
    if (!key) throw new NotFoundException('API key not found or already revoked');
    return key;
  }

  private async assertApplication(principal: UserPrincipal, applicationId: string): Promise<void> {
    const exists = await this.prisma.application.count({
      where: { id: applicationId, organizationId: principal.organizationId },
    });
    if (!exists) throw new NotFoundException('Application not found');
  }
}

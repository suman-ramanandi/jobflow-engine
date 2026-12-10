import { BadRequestException, Injectable } from '@nestjs/common';
import { Page } from '../../common/http/page';
import type { CursorQuery } from '../../common/http/pagination.dto';
import { PrismaService } from '../../infra/prisma.service';

@Injectable()
export class AuditLogService {
  constructor(private readonly prisma: PrismaService) {}

  /** Audit log ids are monotonic, so the id alone is a stable cursor. */
  async list(organizationId: string, query: CursorQuery) {
    const cursor = query.cursor ? parseIdCursor(query.cursor) : undefined;
    const rows = await this.prisma.auditLog.findMany({
      where: { organizationId, ...(cursor !== undefined && { id: { lt: cursor } }) },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    });
    const hasMore = rows.length > query.limit;
    const items = rows.slice(0, query.limit).map((row) => ({ ...row, id: row.id.toString() }));
    const last = items[items.length - 1];
    return new Page(items, {
      limit: query.limit,
      nextCursor: hasMore && last ? Buffer.from(last.id).toString('base64url') : null,
    });
  }
}

function parseIdCursor(raw: string): bigint {
  const decoded = Buffer.from(raw, 'base64url').toString();
  if (!/^\d+$/.test(decoded)) throw new BadRequestException('Invalid cursor');
  return BigInt(decoded);
}

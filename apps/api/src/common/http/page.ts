import { BadRequestException } from '@nestjs/common';

export class Page<T> {
  constructor(
    readonly items: T[],
    readonly meta: { limit: number; nextCursor: string | null },
  ) {}
}

type DateField = 'createdAt' | 'deadLetteredAt';

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`).toString('base64url');
}

function decodeCursor(raw: string): { at: Date; id: string } {
  const [iso, id] = Buffer.from(raw, 'base64url').toString().split('|');
  const at = new Date(iso ?? '');
  if (!id || Number.isNaN(at.getTime())) throw new BadRequestException('Invalid cursor');
  return { at, id };
}

/**
 * Keyset pagination over (field, id). Callers fetch limit + 1 rows so we know
 * whether there is another page without a COUNT(*), which gets slow on big tables.
 */
export function toPage<T extends { id: string } & Partial<Record<DateField, Date | null>>>(
  rows: T[],
  limit: number,
  field: DateField = 'createdAt',
): Page<T> {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  const at = last?.[field];
  return new Page(items, {
    limit,
    nextCursor: hasMore && last && at ? encodeCursor(at, last.id) : null,
  });
}

/** `W` is the Prisma where-input type of the model being paged. */
export function keysetWhere<W>(
  cursor: string | undefined,
  direction: 'asc' | 'desc',
  field: DateField = 'createdAt',
): W {
  if (!cursor) return {} as W;
  const { at, id } = decodeCursor(cursor);
  const op = direction === 'desc' ? 'lt' : 'gt';
  return { OR: [{ [field]: { [op]: at } }, { [field]: at, id: { [op]: id } }] } as W;
}

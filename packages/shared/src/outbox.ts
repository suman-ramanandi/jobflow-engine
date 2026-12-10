import type { Prisma, TransactionClient } from '@jobflow/db';
import { type EventData, type EventType, parseEventData } from './events';

export interface EventRecord<T extends EventType> {
  type: T;
  organizationId: string | null;
  data: EventData<T>;
  jobId?: string;
  queueId?: string;
  workerId?: string;
}

/**
 * Persist an event as part of the caller's transaction. The JobEvent row is the
 * queryable history; the OutboxEvent row is what the relay publishes. Writing both
 * inside the state-change transaction means a committed state change always has
 * its event, and a rolled-back one never leaks out.
 */
export async function recordEvent<T extends EventType>(
  tx: TransactionClient,
  event: EventRecord<T>,
): Promise<void> {
  const data = parseEventData(event.type, event.data) as Prisma.InputJsonObject;

  if (event.organizationId) {
    await tx.jobEvent.create({
      data: {
        organizationId: event.organizationId,
        type: event.type,
        jobId: event.jobId,
        queueId: event.queueId,
        workerId: event.workerId,
        payload: data,
      },
    });
  }

  await tx.outboxEvent.create({
    data: { organizationId: event.organizationId, type: event.type, payload: data },
  });
}

import type { PublishedEvent } from '@jobflow/shared';
import { anonymize } from './events.gateway';

describe('anonymize', () => {
  it('drops the host and name from a shared worker event', () => {
    const event = {
      id: '1',
      type: 'worker.offline',
      organizationId: null,
      occurredAt: new Date().toISOString(),
      data: {
        workerId: '6f1c1f0e-8a59-4c4f-9a49-2d2b8c1d6b11',
        name: 'ops-box-7',
        hostname: 'ip-10-0-3-17',
        reason: 'heartbeat_timeout',
      },
    } as PublishedEvent;

    const out = anonymize(event);

    expect(out.data).toEqual({
      workerId: '6f1c1f0e-8a59-4c4f-9a49-2d2b8c1d6b11',
      name: 'Shared worker',
      hostname: '',
      reason: 'heartbeat_timeout',
    });
    expect(event.data).toMatchObject({ hostname: 'ip-10-0-3-17' });
  });
});

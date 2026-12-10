import { isEventType, parseEventData } from './events';

describe('event payload validation', () => {
  const jobData = {
    jobId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
    queueId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    applicationId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
    name: 'send-email',
    status: 'COMPLETED',
    durationMs: 120,
  };

  it('accepts a well-formed job event', () => {
    expect(parseEventData('job.completed', jobData)).toEqual(jobData);
  });

  it('rejects job events without a job id', () => {
    const { jobId: _jobId, ...rest } = jobData;
    expect(() => parseEventData('job.completed', rest)).toThrow();
  });

  it('validates worker events with their own schema', () => {
    expect(() =>
      parseEventData('worker.online', { workerId: jobData.jobId, name: 'w1', hostname: 'h' }),
    ).not.toThrow();
    expect(() => parseEventData('worker.online', jobData)).toThrow();
  });

  it('knows the supported event names', () => {
    expect(isEventType('queue.paused')).toBe(true);
    expect(isEventType('job.exploded')).toBe(false);
  });
});

import { MetricsService } from './metrics.service';

describe('MetricsService.dashboard', () => {
  let service: MetricsService;
  let build: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    service = new MetricsService({} as never, {} as never);
    build = jest
      .spyOn(service as never as { build: () => Promise<unknown> }, 'build')
      .mockImplementation(async () => ({ at: Date.now() }));
  });

  afterEach(() => jest.useRealTimers());

  it('shares one query between callers for a few seconds', async () => {
    const [a, b] = await Promise.all([
      service.dashboard('org-1', '1h'),
      service.dashboard('org-1', '1h'),
    ]);
    expect(a).toBe(b);
    expect(build).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(5_001);
    await service.dashboard('org-1', '1h');
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('keeps organizations and ranges apart', async () => {
    await service.dashboard('org-1', '1h');
    await service.dashboard('org-2', '1h');
    await service.dashboard('org-1', '24h');
    expect(build).toHaveBeenCalledTimes(3);
  });

  it('does not keep a failed query', async () => {
    build.mockRejectedValueOnce(new Error('db down'));
    await expect(service.dashboard('org-1', '1h')).rejects.toThrow('db down');
    await service.dashboard('org-1', '1h');
    expect(build).toHaveBeenCalledTimes(2);
  });
});

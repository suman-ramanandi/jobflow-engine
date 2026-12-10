import { loadWorkerConfig } from './config';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
};

describe('loadWorkerConfig', () => {
  it('fills in defaults', () => {
    const config = loadWorkerConfig(base);
    expect(config.WORKER_CONCURRENCY).toBe(10);
    expect(config.WORKER_QUEUES).toEqual([]);
    expect(config.JOBFLOW_HANDLER_MODULES).toEqual([]);
    expect(config.name).toMatch(/-\d+$/);
  });

  it('splits comma separated lists and drops blanks', () => {
    const config = loadWorkerConfig({
      ...base,
      WORKER_QUEUES: ' a , b,,',
      JOBFLOW_HANDLER_MODULES: './one.js,./two.js',
    });
    expect(config.WORKER_QUEUES).toEqual(['a', 'b']);
    expect(config.JOBFLOW_HANDLER_MODULES).toEqual(['./one.js', './two.js']);
  });

  it('prefers WORKER_NAME over the generated one', () => {
    expect(loadWorkerConfig({ ...base, WORKER_NAME: 'w-1' }).name).toBe('w-1');
  });

  it('lists every problem at once', () => {
    expect(() => loadWorkerConfig({ WORKER_CONCURRENCY: '0' })).toThrow(
      /DATABASE_URL[\s\S]*REDIS_URL[\s\S]*WORKER_CONCURRENCY/,
    );
  });
});

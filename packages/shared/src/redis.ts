import IORedis, { type RedisOptions } from 'ioredis';

export interface RedisConnectionOptions {
  /** BullMQ workers block on Redis and need maxRetriesPerRequest disabled. */
  blocking?: boolean;
  name?: string;
}

export function createRedis(url: string, options: RedisConnectionOptions = {}): IORedis {
  const config: RedisOptions = {
    connectionName: options.name,
    maxRetriesPerRequest: options.blocking ? null : 3,
    enableReadyCheck: true,
    // Reconnect forever with a capped delay; callers decide what to do while offline.
    retryStrategy: (times) => Math.min(times * 200, 5000),
  };
  return new IORedis(url, config);
}

export type { default as Redis } from 'ioredis';

import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { BullQueueRegistry, createRedis, ScheduleSync, type Redis } from '@jobflow/shared';
import { ENV, type Env } from '../config/env';
import { prismaProvider, PrismaService } from './prisma.service';

export const REDIS = Symbol('REDIS');

@Global()
@Module({
  providers: [
    prismaProvider,
    {
      provide: REDIS,
      inject: [ENV],
      useFactory: (env: Env) => createRedis(env.REDIS_URL, { name: 'jobflow-api' }),
    },
    {
      provide: BullQueueRegistry,
      inject: [REDIS],
      useFactory: (redis: Redis) => new BullQueueRegistry(redis),
    },
    {
      provide: ScheduleSync,
      inject: [REDIS],
      useFactory: (redis: Redis) => new ScheduleSync(redis),
    },
  ],
  exports: [PrismaService, REDIS, BullQueueRegistry, ScheduleSync],
})
export class InfraModule implements OnApplicationShutdown {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly prisma: PrismaService,
    private readonly registry: BullQueueRegistry,
    private readonly scheduleSync: ScheduleSync,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.registry.close();
    await this.scheduleSync.close();
    this.redis.disconnect();
    await this.prisma.$disconnect();
  }
}

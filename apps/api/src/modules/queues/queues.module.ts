import { Module } from '@nestjs/common';
import { QueueHealthService } from './queue-health.service';
import { QueuesController } from './queues.controller';
import { QueuesService } from './queues.service';

@Module({
  controllers: [QueuesController],
  providers: [QueuesService, QueueHealthService],
  exports: [QueuesService, QueueHealthService],
})
export class QueuesModule {}

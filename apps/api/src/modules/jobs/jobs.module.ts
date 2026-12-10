import { Module } from '@nestjs/common';
import { QueuesModule } from '../queues/queues.module';
import { JobActionsService } from './job-actions.service';
import { JobsController } from './jobs.controller';
import { JobsService } from './jobs.service';

@Module({
  imports: [QueuesModule],
  controllers: [JobsController],
  providers: [JobsService, JobActionsService],
  exports: [JobActionsService, JobsService],
})
export class JobsModule {}

import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { DeadLetterController } from './dead-letter.controller';

@Module({
  imports: [JobsModule],
  controllers: [DeadLetterController],
})
export class DeadLetterModule {}

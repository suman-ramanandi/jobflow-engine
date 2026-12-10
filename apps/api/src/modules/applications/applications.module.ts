import { Module } from '@nestjs/common';
import { ApiKeysService } from './api-keys.service';
import { ApplicationsController } from './applications.controller';
import { ApplicationsService } from './applications.service';

@Module({
  controllers: [ApplicationsController],
  providers: [ApplicationsService, ApiKeysService],
})
export class ApplicationsModule {}

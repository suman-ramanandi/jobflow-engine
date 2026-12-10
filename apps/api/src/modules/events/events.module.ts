import { Module } from '@nestjs/common';
import { EventsController } from './events.controller';
import { EventsGateway } from './events.gateway';
import { OutboxRelayService } from './outbox-relay.service';

@Module({
  controllers: [EventsController],
  providers: [EventsGateway, OutboxRelayService],
  exports: [OutboxRelayService],
})
export class EventsModule {}

import { Module } from '@nestjs/common';
import { UsageModule } from '../usage/usage.module';
import { StatusController } from './status.controller';
import { StatusRepository } from './status.repository';
import { StatusService } from './status.service';

/** Availability and per-function switches, readable without a session. */
@Module({
  imports: [UsageModule],
  controllers: [StatusController],
  providers: [StatusRepository, StatusService],
})
export class StatusModule {}

import { Module } from '@nestjs/common';
import { IdempotencyRepository } from './idempotency.repository';
import { IdempotencyService } from './idempotency.service';
import { UsageTasksController } from './usage-tasks.controller';
import { UsageRepository } from './usage.repository';
import { UsageService } from './usage.service';

/**
 * Quotas per person, the spend cap and idempotency: everything that keeps a
 * provider call from costing more than intended, or twice.
 */
@Module({
  controllers: [UsageTasksController],
  providers: [
    UsageRepository,
    UsageService,
    IdempotencyRepository,
    IdempotencyService,
  ],
  exports: [UsageService, IdempotencyService],
})
export class UsageModule {}

import { Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { ScheduledTask } from '../auth/task.guard';
import { UsageService } from './usage.service';

@ApiExcludeController()
@Controller('internal/tasks')
export class UsageTasksController {
  constructor(private readonly usage: UsageService) {}

  @Post('usage-cleanup')
  @ScheduledTask()
  @HttpCode(HttpStatus.OK)
  runUsageCleanup(): Promise<{ purged: number }> {
    return this.usage.runCleanup();
  }
}

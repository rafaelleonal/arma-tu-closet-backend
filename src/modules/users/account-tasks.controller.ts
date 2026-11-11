import { Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { ScheduledTask } from '../auth/task.guard';
import { DeletionTaskResponseDto } from './dto/users.dto';
import { UsersService } from './users.service';

@ApiExcludeController()
@Controller('internal/tasks')
export class AccountTasksController {
  constructor(private readonly users: UsersService) {}

  @Post('account-deletions')
  @ScheduledTask()
  @HttpCode(HttpStatus.OK)
  runAccountDeletions(): Promise<DeletionTaskResponseDto> {
    return this.users.runDeletionTasks();
  }
}

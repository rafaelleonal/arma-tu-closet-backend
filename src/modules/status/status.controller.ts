import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../../shared/decorators/public.decorator';
import { HealthResponseDto, StatusResponseDto } from './dto/status.dto';
import { StatusService } from './status.service';

@ApiTags('Status')
@Public()
@Controller()
export class StatusController {
  constructor(private readonly status: StatusService) {}

  @Get('status')
  @ApiOkResponse({ type: StatusResponseDto })
  getStatus(): Promise<StatusResponseDto> {
    return this.status.getStatus(new Date());
  }

  @Get('health')
  @ApiOkResponse({ type: HealthResponseDto })
  getHealth(): Promise<HealthResponseDto> {
    return this.status.checkHealth();
  }
}

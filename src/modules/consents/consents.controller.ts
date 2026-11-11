import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Put,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import {
  AI_FUNCTIONS,
  isAiFunction,
  type AiFunction,
} from '../../shared/ai/ai-function';
import type { AuthenticatedUser } from '../../shared/auth/authenticated-user';
import { CurrentUser } from '../../shared/decorators/current-user.decorator';
import { AppException } from '../../shared/errors/app.exception';
import { ConsentsService, type ConsentState } from './consents.service';
import {
  ConsentDto,
  ConsentListDto,
  GrantConsentDto,
} from './dto/consents.dto';

function toDto(state: ConsentState): ConsentDto {
  return { ...state, grantedAt: state.grantedAt?.toISOString() ?? null };
}

function knownFunction(value: string): AiFunction {
  if (!isAiFunction(value))
    throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND');
  return value;
}

@ApiTags('Consents')
@ApiBearerAuth()
@Controller('consents')
export class ConsentsController {
  constructor(private readonly consents: ConsentsService) {}

  @Get()
  @ApiOkResponse({ type: ConsentListDto })
  async list(@CurrentUser() user: AuthenticatedUser): Promise<ConsentListDto> {
    return { consents: (await this.consents.list(user.id)).map(toDto) };
  }

  @Put(':function')
  @ApiParam({ name: 'function', enum: AI_FUNCTIONS })
  @ApiOkResponse({ type: ConsentDto })
  async grant(
    @CurrentUser() user: AuthenticatedUser,
    @Param('function') fn: string,
    @Body() body: GrantConsentDto,
  ): Promise<ConsentDto> {
    return toDto(
      await this.consents.grant(user.id, knownFunction(fn), body.provider),
    );
  }

  @Delete(':function')
  @ApiParam({ name: 'function', enum: AI_FUNCTIONS })
  @ApiOkResponse({ type: ConsentDto })
  async revoke(
    @CurrentUser() user: AuthenticatedUser,
    @Param('function') fn: string,
  ): Promise<ConsentDto> {
    return toDto(await this.consents.revoke(user.id, knownFunction(fn)));
  }
}

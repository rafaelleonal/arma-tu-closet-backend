import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../shared/auth/authenticated-user';
import { CurrentUser } from '../../shared/decorators/current-user.decorator';
import { ZodBody } from '../../shared/validation/zod-body';
import { openApiSchemaOf, TryOnResponseDto } from './ai.dto';
import { tryOnRequest, type TryOnRequest } from './contracts/try-on.contract';
import { TryOnService } from './try-on.service';

@ApiTags('AI')
@ApiBearerAuth()
@Controller()
export class TryOnController {
  constructor(private readonly tryOn: TryOnService) {}

  @Post('try-ons')
  @HttpCode(HttpStatus.OK)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'One per garment and photo, 16 to 128 URL-safe characters. The same key never pays for a second picture: while the first attempt runs it gets 409 REQUEST_IN_PROGRESS, and once it ended, 409 ALREADY_PROCESSED. The picture is not stored, so a lost answer needs a new key.',
  })
  @ApiBody({ schema: openApiSchemaOf(tryOnRequest) })
  @ApiOkResponse({ type: TryOnResponseDto })
  generate(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @ZodBody(tryOnRequest) body: TryOnRequest,
  ): Promise<TryOnResponseDto> {
    return this.tryOn.generate(user, idempotencyKey, body, new Date());
  }
}

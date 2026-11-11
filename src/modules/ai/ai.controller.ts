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
import {
  GarmentAnalysisResponseDto,
  openApiSchemaOf,
  OutfitChoiceResponseDto,
} from './ai.dto';
import { AiService } from './ai.service';
import {
  garmentAnalysisRequest,
  type GarmentAnalysisRequest,
} from './contracts/garment-analysis.contract';
import {
  outfitChoiceRequest,
  type OutfitChoiceRequest,
} from './contracts/outfit-choice.contract';

const IDEMPOTENCY_HEADER = {
  name: 'Idempotency-Key',
  required: true,
  description:
    'One per action of the person, 16 to 128 URL-safe characters. A retry with the same key is never charged twice.',
};

@ApiTags('AI')
@ApiBearerAuth()
@Controller()
export class AiController {
  constructor(private readonly ai: AiService) {}

  @Post('garment-analysis')
  @HttpCode(HttpStatus.OK)
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiBody({ schema: openApiSchemaOf(garmentAnalysisRequest) })
  @ApiOkResponse({ type: GarmentAnalysisResponseDto })
  analyzeGarment(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @ZodBody(garmentAnalysisRequest) body: GarmentAnalysisRequest,
  ): Promise<GarmentAnalysisResponseDto> {
    return this.ai.analyzeGarment(user, idempotencyKey, body, new Date());
  }

  @Post('outfit-choice')
  @HttpCode(HttpStatus.OK)
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiBody({ schema: openApiSchemaOf(outfitChoiceRequest) })
  @ApiOkResponse({ type: OutfitChoiceResponseDto })
  chooseOutfit(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @ZodBody(outfitChoiceRequest) body: OutfitChoiceRequest,
  ): Promise<OutfitChoiceResponseDto> {
    return this.ai.chooseOutfit(user, idempotencyKey, body, new Date());
  }
}

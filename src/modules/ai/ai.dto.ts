import { ApiProperty } from '@nestjs/swagger';
import { z, type ZodType } from 'zod';
import { CATEGORIES, COLOR_OPTIONS } from './contracts/wardrobe-vocabulary';

export class GarmentSuggestionDto {
  @ApiProperty({ maxLength: 60 })
  name: string;

  @ApiProperty({ enum: CATEGORIES })
  category: string;

  @ApiProperty({ enum: COLOR_OPTIONS, isArray: true })
  colors: string[];
}

export class GarmentAnalysisResponseDto {
  @ApiProperty({
    type: GarmentSuggestionDto,
    description: 'A proposal. The app applies it only after confirmation.',
  })
  suggestion: GarmentSuggestionDto;
}

export class OutfitChoiceResponseDto {
  @ApiProperty({ minimum: 0, maximum: 4 })
  index: number;
}

export class TryOnResponseDto {
  @ApiProperty({
    description:
      'The picture as `data:image/jpeg;base64,…`. An approximate view: it never becomes closet data and is not stored.',
  })
  imageDataUrl: string;

  @ApiProperty({
    description:
      'True when no picture was generated and this is the person’s own photo.',
  })
  simulated: boolean;
}

/** The request contract is the zod schema; this publishes it in OpenAPI. */
export function openApiSchemaOf(schema: ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...jsonSchema } = z.toJSONSchema(schema);
  return jsonSchema;
}

import { ApiProperty } from '@nestjs/swagger';

export class FeatureStatusDto {
  @ApiProperty()
  enabled: boolean;
}

export class TryOnRouteDto {
  @ApiProperty({
    description: 'True when nothing is sent and no picture is generated.',
  })
  simulated: boolean;

  @ApiProperty({
    type: [String],
    description: 'Who receives both photos, in the order they travel.',
  })
  processors: string[];

  @ApiProperty({
    description:
      'Days a processor may keep the photos; 0 when dropped after answering.',
  })
  retentionDays: number;
}

export class TryOnStatusDto {
  @ApiProperty()
  enabled: boolean;

  @ApiProperty({
    type: TryOnRouteDto,
    nullable: true,
    description:
      'The route the confirmation is written from. Null when the fitting room is off.',
  })
  route: TryOnRouteDto | null;
}

export class FeaturesDto {
  @ApiProperty({ type: FeatureStatusDto })
  garmentAnalysis: FeatureStatusDto;

  @ApiProperty({ type: FeatureStatusDto })
  outfitChoice: FeatureStatusDto;

  @ApiProperty({ type: TryOnStatusDto })
  tryOn: TryOnStatusDto;
}

export class StatusResponseDto {
  @ApiProperty({ enum: ['ok'] })
  status: 'ok';

  @ApiProperty()
  version: string;

  @ApiProperty({ type: FeaturesDto })
  features: FeaturesDto;
}

export class HealthResponseDto {
  @ApiProperty({ enum: ['ok'] })
  database: 'ok';
}

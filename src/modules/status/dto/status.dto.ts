import { ApiProperty } from '@nestjs/swagger';

export class FeatureStatusDto {
  @ApiProperty()
  enabled: boolean;
}

export class FeaturesDto {
  @ApiProperty({ type: FeatureStatusDto })
  garmentAnalysis: FeatureStatusDto;

  @ApiProperty({ type: FeatureStatusDto })
  outfitChoice: FeatureStatusDto;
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

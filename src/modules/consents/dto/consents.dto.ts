import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';
import { AI_FUNCTIONS } from '../../../shared/ai/ai-function';

export class GrantConsentDto {
  @ApiProperty({
    description: 'The provider named in the permission the person accepted.',
    example: 'openai',
  })
  @IsString()
  @Matches(/^[a-z0-9-]{1,40}$/)
  provider: string;
}

export class ConsentDto {
  @ApiProperty({ enum: AI_FUNCTIONS })
  function: string;

  @ApiProperty({ description: 'Who receives the data for this function.' })
  provider: string;

  @ApiProperty()
  granted: boolean;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  grantedAt: string | null;
}

export class ConsentListDto {
  @ApiProperty({ type: [ConsentDto] })
  consents: ConsentDto[];
}

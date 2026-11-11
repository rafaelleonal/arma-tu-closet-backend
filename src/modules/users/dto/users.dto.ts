import { ApiProperty } from '@nestjs/swagger';

export class MeResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;
}

export class AccountDeletionResponseDto {
  @ApiProperty({
    enum: ['deleted', 'pending'],
    description:
      'pending: the account is already blocked and the removal is retried.',
  })
  status: 'deleted' | 'pending';
}

export class DeletionTaskResponseDto {
  @ApiProperty()
  completed: number;

  @ApiProperty()
  stillPending: number;

  @ApiProperty()
  purged: number;
}

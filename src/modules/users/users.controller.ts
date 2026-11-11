import { Controller, Delete, Get, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../shared/auth/authenticated-user';
import { CurrentUser } from '../../shared/decorators/current-user.decorator';
import { AccountDeletionResponseDto, MeResponseDto } from './dto/users.dto';
import { UsersService } from './users.service';

@ApiTags('Account')
@ApiBearerAuth()
@Controller('me')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOkResponse({ type: MeResponseDto })
  async getMe(@CurrentUser() user: AuthenticatedUser): Promise<MeResponseDto> {
    const profile = await this.users.getProfile(user.id);
    return { id: profile.id, createdAt: profile.createdAt.toISOString() };
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AccountDeletionResponseDto })
  async deleteMe(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<AccountDeletionResponseDto> {
    return { status: await this.users.requestDeletion(user, new Date()) };
  }
}

import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration';
import { AccountTasksController } from './account-tasks.controller';
import { IDENTITY_ADMIN } from './identity-admin';
import { SupabaseIdentityAdmin } from './supabase-identity-admin';
import { UsersController } from './users.controller';
import { UsersRepository } from './users.repository';
import { UsersService } from './users.service';

/** The account itself: its profile and its deletion. */
@Module({
  controllers: [UsersController, AccountTasksController],
  providers: [
    UsersRepository,
    UsersService,
    {
      provide: IDENTITY_ADMIN,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => {
        const { baseUrl, secretKey } = config.get('identityAdmin', {
          infer: true,
        });
        return new SupabaseIdentityAdmin(baseUrl, secretKey);
      },
    },
  ],
})
export class UsersModule {}

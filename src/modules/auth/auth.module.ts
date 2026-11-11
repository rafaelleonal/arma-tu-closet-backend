import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import type { AppConfig } from '../../config/configuration';
import { JwksTokenVerifier } from '../../shared/auth/token-verifier';
import { AuthGuard } from './auth.guard';
import { AuthRepository } from './auth.repository';
import { AuthService } from './auth.service';
import {
  GOOGLE_ISSUER,
  GOOGLE_JWKS_URL,
  TASK_TOKEN_VERIFIER,
  USER_TOKEN_VERIFIER,
} from './auth.tokens';
import { TaskGuard } from './task.guard';

/** Sessions: who is calling. Supabase Auth issues the token; this verifies it. */
@Global()
@Module({
  providers: [
    AuthRepository,
    AuthService,
    TaskGuard,
    { provide: APP_GUARD, useClass: AuthGuard },
    {
      provide: USER_TOKEN_VERIFIER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => {
        const auth = config.get('auth', { infer: true });
        return JwksTokenVerifier.fromRemote(auth.jwksUrl, {
          issuer: auth.issuer,
          audience: auth.audience,
          algorithms: ['ES256', 'RS256'],
        });
      },
    },
    {
      provide: TASK_TOKEN_VERIFIER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) =>
        JwksTokenVerifier.fromRemote(GOOGLE_JWKS_URL, {
          issuer: GOOGLE_ISSUER,
          audience:
            config.get('tasks', { infer: true })?.audience ?? 'tasks-disabled',
          algorithms: ['RS256'],
        }),
    },
  ],
  exports: [TaskGuard, TASK_TOKEN_VERIFIER],
})
export class AuthModule {}

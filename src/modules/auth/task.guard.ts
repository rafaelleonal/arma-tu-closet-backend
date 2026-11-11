import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { AppConfig } from '../../config/configuration';
import type { TokenVerifier } from '../../shared/auth/token-verifier';
import { Public } from '../../shared/decorators/public.decorator';
import { AppException } from '../../shared/errors/app.exception';
import { extractBearerToken } from './auth.service';
import { TASK_TOKEN_VERIFIER } from './auth.tokens';

/**
 * Cloud Run scales to zero, so periodic work arrives as HTTP calls from Cloud
 * Scheduler. Only its service account, with a token minted for this API, passes.
 */
@Injectable()
export class TaskGuard implements CanActivate {
  constructor(
    @Inject(TASK_TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const tasks = this.config.get('tasks', { infer: true });
    const request = context.switchToHttp().getRequest<Request>();
    const token = extractBearerToken(request.headers.authorization);
    if (!tasks || !token) throw denied();

    const claims = await this.verifier.verify(token).catch(() => {
      throw denied();
    });
    const isSchedulerAccount =
      claims.email === tasks.serviceAccountEmail &&
      claims.email_verified === true;
    if (!isSchedulerAccount) throw denied();
    return true;
  }
}

function denied(): AppException {
  return new AppException(HttpStatus.FORBIDDEN, 'PERMISSION_DENIED');
}

/** A route called by the scheduler instead of a person. */
export const ScheduledTask = () =>
  applyDecorators(Public(), UseGuards(TaskGuard));

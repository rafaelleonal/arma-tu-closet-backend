import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration';
import type { AuthenticatedUser } from '../../shared/auth/authenticated-user';
import { AppException } from '../../shared/errors/app.exception';
import { SafeLogger } from '../../shared/logging/safe-logger';
import { IDENTITY_ADMIN, type IdentityAdmin } from './identity-admin';
import { UsersRepository, type UserRecord } from './users.repository';

export type DeletionStatus = 'deleted' | 'pending';

export interface DeletionTaskCounts {
  completed: number;
  stillPending: number;
  purged: number;
}

/** Longer than any access token issued before the deletion can live. */
export const TOMBSTONE_HOURS = 24;
const DELETIONS_PER_RUN = 50;

@Injectable()
export class UsersService {
  constructor(
    private readonly users: UsersRepository,
    @Inject(IDENTITY_ADMIN) private readonly identityAdmin: IdentityAdmin,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly logger: SafeLogger,
  ) {}

  async getProfile(userId: string): Promise<UserRecord> {
    const user = await this.users.findById(userId);
    if (!user) throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND');
    return user;
  }

  /**
   * Marking the request comes first: from that instant every other call with
   * this account is refused, even with a token that has not expired.
   */
  async requestDeletion(
    user: AuthenticatedUser,
    now: Date,
  ): Promise<DeletionStatus> {
    this.assertRecentAuthentication(user, now);
    await this.users.markDeletionRequested(user.id);
    return (await this.completeDeletion(user.id)) ? 'deleted' : 'pending';
  }

  /** Retries what a request could not finish and removes expired tombstones. */
  async runDeletionTasks(): Promise<DeletionTaskCounts> {
    const pendingIds =
      await this.users.findPendingDeletionIds(DELETIONS_PER_RUN);
    let completed = 0;
    for (const userId of pendingIds)
      if (await this.completeDeletion(userId)) completed += 1;
    const purged = await this.users.purgeDeletedAccounts(TOMBSTONE_HOURS);
    const counts = {
      completed,
      stillPending: pendingIds.length - completed,
      purged,
    };
    this.logger.task({ task: 'account-deletions', counts });
    return counts;
  }

  private async completeDeletion(userId: string): Promise<boolean> {
    try {
      await this.users.erasePersonalData(userId);
      await this.identityAdmin.deleteUser(userId);
    } catch (error) {
      this.logger.error('ACCOUNT_DELETION_INCOMPLETE', error);
      return false;
    }
    await this.users.markIdentityDeleted(userId);
    return true;
  }

  private assertRecentAuthentication(user: AuthenticatedUser, now: Date): void {
    const { reauthenticationMaxAgeSeconds } = this.config.get('auth', {
      infer: true,
    });
    const ageSeconds = user.authenticatedAt
      ? (now.getTime() - user.authenticatedAt.getTime()) / 1000
      : Number.POSITIVE_INFINITY;
    if (ageSeconds > reauthenticationMaxAgeSeconds)
      throw new AppException(HttpStatus.FORBIDDEN, 'REAUTHENTICATION_REQUIRED');
  }
}

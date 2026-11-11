import type { ConfigService } from '@nestjs/config';
import { mock } from 'jest-mock-extended';
import type { AppConfig } from '../../config/configuration';
import { SafeLogger } from '../../shared/logging/safe-logger';
import { IdentityAdminError, type IdentityAdmin } from './identity-admin';
import { UsersRepository } from './users.repository';
import { TOMBSTONE_HOURS, UsersService } from './users.service';

const userId = '6f0c2f4e-8a55-4c1b-9d3e-2b7a1c9e4f10';
const now = new Date('2026-11-11T12:00:00Z');
const minutesAgo = (minutes: number) =>
  new Date(now.getTime() - minutes * 60_000);

describe('UsersService', () => {
  const users = mock<UsersRepository>();
  const identityAdmin = mock<IdentityAdmin>();
  const config = mock<ConfigService<AppConfig, true>>();
  const logger = mock<SafeLogger>();
  const service = new UsersService(users, identityAdmin, config, logger);

  beforeEach(() => {
    jest.resetAllMocks();
    config.get.mockReturnValue({ reauthenticationMaxAgeSeconds: 600 });
    users.purgeDeletedAccounts.mockResolvedValue(0);
  });

  describe('getProfile', () => {
    it('returns the account of the person asking', async () => {
      const record = { id: userId, createdAt: now };
      users.findById.mockResolvedValue(record);

      await expect(service.getProfile(userId)).resolves.toBe(record);
    });

    it('reports a missing account as not found', async () => {
      users.findById.mockResolvedValue(null);

      await expect(service.getProfile(userId)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });
  });

  describe('requestDeletion', () => {
    const freshUser = { id: userId, authenticatedAt: minutesAgo(2) };

    it('blocks the account before touching the identity provider', async () => {
      const order: string[] = [];
      users.markDeletionRequested.mockImplementation(() => {
        order.push('blocked');
        return Promise.resolve();
      });
      identityAdmin.deleteUser.mockImplementation(() => {
        order.push('identity');
        return Promise.resolve();
      });

      await service.requestDeletion(freshUser, now);

      expect(order).toEqual(['blocked', 'identity']);
    });

    it('erases what the person owns before removing the identity', async () => {
      const order: string[] = [];
      users.erasePersonalData.mockImplementation(() => {
        order.push('data');
        return Promise.resolve();
      });
      identityAdmin.deleteUser.mockImplementation(() => {
        order.push('identity');
        return Promise.resolve();
      });

      await service.requestDeletion(freshUser, now);

      expect(users.erasePersonalData).toHaveBeenCalledWith(userId);
      expect(order).toEqual(['data', 'identity']);
    });

    it('keeps the deletion pending when the data cannot be erased yet', async () => {
      users.erasePersonalData.mockRejectedValue(new Error('lock timeout'));

      await expect(service.requestDeletion(freshUser, now)).resolves.toBe(
        'pending',
      );
      expect(identityAdmin.deleteUser).not.toHaveBeenCalled();
      expect(users.markIdentityDeleted).not.toHaveBeenCalled();
    });

    it('reports the account deleted once the identity is gone', async () => {
      await expect(service.requestDeletion(freshUser, now)).resolves.toBe(
        'deleted',
      );
      expect(identityAdmin.deleteUser).toHaveBeenCalledWith(userId);
      expect(users.markIdentityDeleted).toHaveBeenCalledWith(userId);
    });

    it('keeps the deletion pending when the identity provider fails', async () => {
      identityAdmin.deleteUser.mockRejectedValue(
        new IdentityAdminError('status 503'),
      );

      await expect(service.requestDeletion(freshUser, now)).resolves.toBe(
        'pending',
      );
      expect(users.markDeletionRequested).toHaveBeenCalledWith(userId);
      expect(users.markIdentityDeleted).not.toHaveBeenCalled();
    });

    it.each([
      ['signed in 11 minutes ago', minutesAgo(11)],
      ['has no known sign-in time', null],
    ])(
      'asks to sign in again when the person %s',
      async (_case, authenticatedAt) => {
        const staleUser = { id: userId, authenticatedAt };

        await expect(
          service.requestDeletion(staleUser, now),
        ).rejects.toMatchObject({ code: 'REAUTHENTICATION_REQUIRED' });
        expect(users.markDeletionRequested).not.toHaveBeenCalled();
        expect(identityAdmin.deleteUser).not.toHaveBeenCalled();
      },
    );
  });

  describe('runDeletionTasks', () => {
    it('retries pending deletions and counts the ones that still fail', async () => {
      users.findPendingDeletionIds.mockResolvedValue(['a', 'b', 'c']);
      identityAdmin.deleteUser.mockImplementation((id) =>
        id === 'b'
          ? Promise.reject(new IdentityAdminError('network'))
          : Promise.resolve(),
      );
      users.purgeDeletedAccounts.mockResolvedValue(4);

      const counts = await service.runDeletionTasks();

      expect(counts).toEqual({ completed: 2, stillPending: 1, purged: 4 });
      expect(users.markIdentityDeleted).toHaveBeenCalledTimes(2);
      expect(users.markIdentityDeleted).not.toHaveBeenCalledWith('b');
    });

    it('purges tombstones only after the access token lifetime', async () => {
      users.findPendingDeletionIds.mockResolvedValue([]);

      await service.runDeletionTasks();

      expect(users.purgeDeletedAccounts).toHaveBeenCalledWith(TOMBSTONE_HOURS);
      expect(TOMBSTONE_HOURS).toBeGreaterThanOrEqual(1);
    });
  });
});

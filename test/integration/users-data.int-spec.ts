import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { AuthRepository } from '../../src/modules/auth/auth.repository';
import { UsersRepository } from '../../src/modules/users/users.repository';
import type { PrismaService } from '../../src/shared/database/prisma.service';
import {
  createOwnerPool,
  createRuntimePrisma,
  resetDatabase,
} from '../support/database';

describe('account rows, with the runtime role on a real database', () => {
  let prisma: PrismaService;
  let owner: Pool;
  let auth: AuthRepository;
  let users: UsersRepository;

  const stateOf = async (userId: string) =>
    (
      await owner.query<{
        deletion_requested_at: Date | null;
        identity_deleted_at: Date | null;
      }>(
        'SELECT deletion_requested_at, identity_deleted_at FROM users WHERE id = $1',
        [userId],
      )
    ).rows[0];
  const countUsers = async () =>
    (await owner.query<{ count: string }>('SELECT count(*) FROM users')).rows[0]
      .count;

  beforeAll(() => {
    prisma = createRuntimePrisma();
    owner = createOwnerPool();
    auth = new AuthRepository(prisma);
    users = new UsersRepository(prisma);
  });
  beforeEach(() => resetDatabase(owner));
  afterAll(async () => {
    await prisma.$disconnect();
    await owner.end();
  });

  describe('AuthRepository.findOrCreateAccount', () => {
    it('creates one row when the first requests of an account arrive together', async () => {
      const userId = randomUUID();

      const states = await Promise.all(
        Array.from({ length: 12 }, () => auth.findOrCreateAccount(userId)),
      );

      expect(states).toHaveLength(12);
      expect(states.every((state) => state.deletionRequestedAt === null)).toBe(
        true,
      );
      expect(await countUsers()).toBe('1');
    });

    it('reports the deletion of an account instead of creating it again', async () => {
      const userId = randomUUID();
      await auth.findOrCreateAccount(userId);
      await users.markDeletionRequested(userId);
      await users.markIdentityDeleted(userId);

      const state = await auth.findOrCreateAccount(userId);

      expect(state.deletionRequestedAt).toBeInstanceOf(Date);
      expect(await countUsers()).toBe('1');
    });
  });

  describe('UsersRepository', () => {
    it('returns only the account that was asked for', async () => {
      const [mine, theirs] = [randomUUID(), randomUUID()];
      await auth.findOrCreateAccount(mine);
      await auth.findOrCreateAccount(theirs);

      const found = await users.findById(mine);

      expect(found?.id).toBe(mine);
      expect(await users.findById(randomUUID())).toBeNull();
    });

    it('keeps the instant of the first deletion request', async () => {
      const userId = randomUUID();
      await auth.findOrCreateAccount(userId);
      await users.markDeletionRequested(userId);
      const first = (await stateOf(userId)).deletion_requested_at;

      await users.markDeletionRequested(userId);

      expect((await stateOf(userId)).deletion_requested_at).toEqual(first);
    });

    it('does not record a deleted identity without a deletion request', async () => {
      const userId = randomUUID();
      await auth.findOrCreateAccount(userId);

      await users.markIdentityDeleted(userId);

      expect((await stateOf(userId)).identity_deleted_at).toBeNull();
    });

    it('lists the deletions that still need the identity provider', async () => {
      const [untouched, pending, finished] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      for (const id of [untouched, pending, finished])
        await auth.findOrCreateAccount(id);
      await users.markDeletionRequested(pending);
      await users.markDeletionRequested(finished);
      await users.markIdentityDeleted(finished);

      expect(await users.findPendingDeletionIds(10)).toEqual([pending]);
    });

    it('purges a tombstone only after it outlives the access tokens', async () => {
      const [expired, recent, pending] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      for (const id of [expired, recent, pending]) {
        await auth.findOrCreateAccount(id);
        await users.markDeletionRequested(id);
      }
      await users.markIdentityDeleted(expired);
      await users.markIdentityDeleted(recent);
      await owner.query(
        "UPDATE users SET identity_deleted_at = now() - interval '25 hours' WHERE id = $1",
        [expired],
      );

      const purged = await users.purgeDeletedAccounts(24);

      expect(purged).toBe(1);
      expect(await stateOf(expired)).toBeUndefined();
      expect(await stateOf(recent)).toBeDefined();
      expect(await stateOf(pending)).toBeDefined();
    });
  });

  describe('privileges of the runtime role', () => {
    it('cannot delete an account row directly', async () => {
      const userId = randomUUID();
      await auth.findOrCreateAccount(userId);

      await expect(
        prisma.$executeRaw`DELETE FROM users WHERE id = ${userId}::uuid`,
      ).rejects.toThrow(/permission denied/);
      expect(await countUsers()).toBe('1');
    });

    it('cannot purge tombstones younger than the access token lifetime', async () => {
      await expect(users.purgeDeletedAccounts(0)).rejects.toThrow(
        /tombstone_age/,
      );
    });

    it('cannot change the schema', async () => {
      await expect(
        prisma.$executeRawUnsafe('ALTER TABLE users ADD COLUMN email TEXT'),
      ).rejects.toThrow(/must be owner/);
    });
  });
});

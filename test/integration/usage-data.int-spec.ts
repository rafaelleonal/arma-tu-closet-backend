import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AiConfig } from '../../src/config/configuration';
import { AuthRepository } from '../../src/modules/auth/auth.repository';
import { ConsentsRepository } from '../../src/modules/consents/consents.repository';
import { IdempotencyRepository } from '../../src/modules/usage/idempotency.repository';
import {
  spendPeriods,
  usageWindows,
} from '../../src/modules/usage/usage.periods';
import { UsageRepository } from '../../src/modules/usage/usage.repository';
import { UsersRepository } from '../../src/modules/users/users.repository';
import type { PrismaService } from '../../src/shared/database/prisma.service';
import {
  createOwnerPool,
  createRuntimePrisma,
  resetDatabase,
} from '../support/database';

const now = new Date('2026-11-11T12:34:20Z');
const OUTFIT_RESERVE = 17_000;

function policy(overrides: {
  ratePerMinute?: number;
  dailyLimit?: number;
  dailyMicroUsd?: number;
  tryOnDailyMicroUsd?: number;
}): AiConfig {
  const limits = {
    dailyLimit: overrides.dailyLimit ?? 1_000,
    monthlyLimit: 1_000,
  };
  return {
    ratePerMinute: overrides.ratePerMinute ?? 1_000,
    budget: {
      dailyMicroUsd: overrides.dailyMicroUsd ?? 1_000_000_000,
      monthlyMicroUsd: 1_000_000_000,
    },
    functions: { 'garment-analysis': limits, 'outfit-choice': limits },
    tryOn: {
      ...limits,
      budget: {
        dailyMicroUsd: overrides.tryOnDailyMicroUsd ?? 1_000_000_000,
        monthlyMicroUsd: 1_000_000_000,
      },
    },
  } as unknown as AiConfig;
}

describe('AI limits and permissions, with the runtime role on a real database', () => {
  let prisma: PrismaService;
  let owner: Pool;
  let accounts: AuthRepository;
  let users: UsersRepository;
  let usage: UsageRepository;
  let keys: IdempotencyRepository;
  let consents: ConsentsRepository;

  const newUser = async () => {
    const userId = randomUUID();
    await accounts.findOrCreateAccount(userId);
    return userId;
  };
  const reserveOutfit = (
    userId: string,
    ai: AiConfig,
    amount = OUTFIT_RESERVE,
  ) =>
    usage.reserve(
      userId,
      usageWindows('outfit-choice', ai, now),
      spendPeriods(ai, now),
      amount,
    );
  const usageRow = async (
    userId: string,
    period: string,
    fn = 'outfit-choice',
  ) =>
    (
      await owner.query<{ used: number; reserved: number }>(
        'SELECT used, reserved FROM ai_usage WHERE user_id = $1 AND function = $2 AND period = $3',
        [userId, fn, period],
      )
    ).rows[0];
  const spendRow = async (period: string) => {
    const { rows } = await owner.query<{ reserved: string; actual: string }>(
      'SELECT reserved_microusd AS reserved, actual_microusd AS actual FROM ai_spend WHERE period = $1',
      [period],
    );
    return (
      rows[0] && {
        reserved: Number(rows[0].reserved),
        actual: Number(rows[0].actual),
      }
    );
  };
  const count = async (table: string, userId: string) =>
    Number(
      (
        await owner.query<{ count: string }>(
          `SELECT count(*) FROM ${table} WHERE user_id = $1`,
          [userId],
        )
      ).rows[0].count,
    );

  beforeAll(() => {
    prisma = createRuntimePrisma();
    owner = createOwnerPool();
    accounts = new AuthRepository(prisma);
    users = new UsersRepository(prisma);
    usage = new UsageRepository(prisma);
    keys = new IdempotencyRepository(prisma);
    consents = new ConsentsRepository(prisma);
  });
  beforeEach(() => resetDatabase(owner));
  afterAll(async () => {
    await prisma.$disconnect();
    await owner.end();
  });

  describe('Staging fitting allowance', () => {
    const grant = readFileSync('prisma/enable-beta-fittings.sql', 'utf8');
    const extend = readFileSync('prisma/extend-beta-month.sql', 'utf8');
    const attempt = (id: string, time: Date = now) =>
      usage.reserve(
        id,
        usageWindows('try-on', policy({ dailyLimit: 10 }), time),
        [],
        0,
      );
    const trial = async () => {
      const id = await newUser();
      await owner.query(
        "UPDATE users SET created_at = '2026-12-01' WHERE id = $1",
        [id],
      );
      await owner.query(
        "INSERT INTO ai_usage (user_id,function,period,used,expires_at) VALUES ($1,'try-on','earlier',1,now()+interval '1 day')",
        [id],
      );
      return id;
    };
    it('fails closed on zero or several accounts with trial activity', async () => {
      await expect(owner.query(grant)).rejects.toThrow();
      await trial();
      await trial();
      await expect(owner.query(grant)).rejects.toThrow();
      expect(
        (
          await owner.query(
            'SELECT id FROM users WHERE try_on_daily_limit IS NOT NULL',
          )
        ).rows,
      ).toEqual([]);
    });
    it('requires the same sole active holder and never lets the runtime grant credit', async () => {
      await expect(owner.query(extend)).rejects.toThrow();
      const tester = await trial();
      await expect(owner.query(extend)).rejects.toThrow();
      await owner.query(grant);
      await expect(
        prisma.$executeRaw`UPDATE users SET try_on_monthly_limit=620, try_on_monthly_until=now()`,
      ).rejects.toThrow();
      await owner.query(
        'UPDATE users SET deletion_requested_at=now() WHERE id=$1',
        [tester],
      );
      await expect(owner.query(extend)).rejects.toThrow();
      await owner.query(
        'UPDATE users SET deletion_requested_at=NULL WHERE id=$1',
        [tester],
      );
      await trial();
      await expect(owner.query(extend)).rejects.toThrow();
    });
    it('keeps the existing counters, limits concurrent usage and expires at the UTC boundary', async () => {
      const tester = await trial();
      await owner.query(grant);
      await owner.query(extend);
      await owner.query(extend);
      const other = await newUser();
      const ai = policy({ dailyLimit: 10 });
      ai.tryOn.monthlyLimit = 40;
      const windows = usageWindows('try-on', ai, now);
      const reserve = (id: string) => usage.reserve(id, windows, [], 0);
      const assigned = await owner.query(
        `SELECT try_on_monthly_until = (date_trunc('month',now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC' AS expires
         FROM users WHERE try_on_monthly_limit IS NOT NULL`,
      );
      expect(assigned.rows).toEqual([{ expires: true }]);
      for (const id of [tester, other]) {
        await owner.query(
          "INSERT INTO ai_usage(user_id,function,period,used,expires_at) VALUES ($1,'try-on',$2,40,now()+interval '1 day')",
          [id, windows[2].period],
        );
      }
      const monthDenied = { kind: 'usage', window: { kind: 'month' } };
      expect(await reserve(other)).toMatchObject(monthDenied);
      expect(await reserve(tester)).toBeNull();
      await owner.query(
        'UPDATE ai_usage SET used=618 WHERE user_id=$1 AND period=$2',
        [tester, windows[2].period],
      );
      const racers = await Promise.all(
        Array.from({ length: 6 }, () => reserve(tester)),
      );
      expect(racers.filter((r) => r === null)).toHaveLength(1);
      expect(await usageRow(tester, windows[2].period, 'try-on')).toEqual({
        used: 618,
        reserved: 2,
      });
      expect(await reserve(tester)).toMatchObject(monthDenied);
      await owner.query(
        "UPDATE users SET try_on_monthly_until=now()-interval '1 second' WHERE id=$1",
        [tester],
      );
      await owner.query(
        'UPDATE ai_usage SET used=40 WHERE user_id=$1 AND period=$2',
        [tester, windows[2].period],
      );
      expect(await reserve(tester)).toMatchObject(monthDenied);
    });
    it('still enforces the fitting spend cap during the allowance', async () => {
      const tester = await trial();
      await owner.query(grant);
      await owner.query(extend);
      const ai = policy({ tryOnDailyMicroUsd: 1 });
      expect(
        await usage.reserve(
          tester,
          usageWindows('try-on', ai, now),
          spendPeriods(ai, now, 'try-on'),
          2,
        ),
      ).toMatchObject({
        kind: 'spend',
        period: { period: 'try-on:day:2026-11-11' },
      });
      expect(await usageRow(tester, 'month:2026-11', 'try-on')).toBeUndefined();
    });
    it('applies only to the sole tester and only to the daily fitting window', async () => {
      const tester = await trial();
      await owner.query(grant);
      await owner.query(grant);
      const other = await newUser();
      await expect(
        prisma.$executeRaw`UPDATE users SET try_on_daily_limit=20`,
      ).rejects.toThrow();
      for (const [id, total] of [
        [tester, 20],
        [other, 10],
      ] as const) {
        const outcomes = await Promise.all(
          Array.from({ length: 23 }, () => attempt(id)),
        );
        expect(outcomes.filter((value) => value === null)).toHaveLength(total);
      }
      const ai = policy({ dailyLimit: 1 });
      expect(await reserveOutfit(tester, ai)).toBeNull();
      expect(await reserveOutfit(tester, ai)).toMatchObject({
        kind: 'usage',
        window: { kind: 'day' },
      });
      const windows = usageWindows(
        'try-on',
        ai,
        new Date(now.getTime() + 86400000),
      );
      windows[2].limit = 20;
      expect(await usage.reserve(tester, windows, [], 0)).toMatchObject({
        kind: 'usage',
        window: { kind: 'month' },
      });
    });
  });

  describe('UsageRepository.reserve', () => {
    it('lets through exactly the daily limit when 40 calls arrive together', async () => {
      const userId = await newUser();
      const ai = policy({ dailyLimit: 7 });

      const refusals = await Promise.all(
        Array.from({ length: 40 }, () => reserveOutfit(userId, ai)),
      );

      expect(refusals.filter((refusal) => refusal === null)).toHaveLength(7);
      expect(
        refusals.every(
          (refusal) =>
            refusal === null ||
            (refusal.kind === 'usage' && refusal.window.kind === 'day'),
        ),
      ).toBe(true);
      expect(await usageRow(userId, 'day:2026-11-11')).toEqual({
        used: 0,
        reserved: 7,
      });
    });

    it('lets through exactly the rate limit, across both functions', async () => {
      const userId = await newUser();
      const ai = policy({ ratePerMinute: 6 });
      const reserveFor = (fn: 'outfit-choice' | 'garment-analysis') =>
        usage.reserve(
          userId,
          usageWindows(fn, ai, now),
          spendPeriods(ai, now),
          2_000,
        );

      const refusals = await Promise.all(
        Array.from({ length: 30 }, (_, index) =>
          reserveFor(index % 2 === 0 ? 'outfit-choice' : 'garment-analysis'),
        ),
      );

      expect(refusals.filter((refusal) => refusal === null)).toHaveLength(6);
    });

    it('never passes the spend cap when many people call together', async () => {
      const people = await Promise.all(Array.from({ length: 10 }, newUser));
      const ai = policy({ dailyMicroUsd: 100_000 });

      const refusals = await Promise.all(
        people.flatMap((userId) =>
          Array.from({ length: 4 }, () => reserveOutfit(userId, ai)),
        ),
      );

      expect(refusals.filter((refusal) => refusal === null)).toHaveLength(5);
      expect(await spendRow('day:2026-11-11')).toEqual({
        reserved: 85_000,
        actual: 0,
      });
    });

    it('takes nothing from the person when the budget refuses', async () => {
      const userId = await newUser();
      const someoneElse = await newUser();
      const ai = policy({ dailyMicroUsd: OUTFIT_RESERVE });
      await reserveOutfit(someoneElse, ai);

      const refusal = await reserveOutfit(userId, ai);

      expect(refusal).toMatchObject({ kind: 'spend' });
      expect(await count('ai_usage', userId)).toBe(0);
    });

    it('refuses a call that alone costs more than the cap', async () => {
      const userId = await newUser();

      const refusal = await reserveOutfit(
        userId,
        policy({ dailyMicroUsd: 16_999 }),
      );

      expect(refusal).toMatchObject({ kind: 'spend' });
      expect(await spendRow('day:2026-11-11')).toBeUndefined();
    });

    it('counts each person and each function on their own', async () => {
      const [ana, beto] = [await newUser(), await newUser()];
      const ai = policy({ dailyLimit: 1 });
      await reserveOutfit(ana, ai);

      expect(await reserveOutfit(ana, ai)).toMatchObject({ kind: 'usage' });
      expect(await reserveOutfit(beto, ai)).toBeNull();
      expect(
        await usage.reserve(
          ana,
          usageWindows('garment-analysis', ai, now),
          spendPeriods(ai, now),
          2_000,
        ),
      ).toBeNull();
    });
  });

  describe('the fitting room’s own cap', () => {
    const PICTURE_RESERVE = 300_000;
    const reserveTryOn = (userId: string, ai: AiConfig) =>
      usage.reserve(
        userId,
        usageWindows('try-on', ai, now),
        spendPeriods(ai, now, 'try-on'),
        PICTURE_RESERVE,
      );

    it('lets through exactly what fits when 20 pictures are asked for together', async () => {
      const userId = await newUser();
      // Room for three pictures of its own, and plenty in the overall budget.
      const ai = policy({ tryOnDailyMicroUsd: 3 * PICTURE_RESERVE + 1 });

      const refusals = await Promise.all(
        Array.from({ length: 20 }, () => reserveTryOn(userId, ai)),
      );

      expect(refusals.filter((refusal) => refusal === null)).toHaveLength(3);
      expect(
        refusals.every(
          (refusal) =>
            refusal === null ||
            (refusal.kind === 'spend' &&
              refusal.period.period === 'try-on:day:2026-11-11'),
        ),
      ).toBe(true);
      // A refusal rolls back what it had already taken from the overall budget.
      expect(await spendRow('day:2026-11-11')).toEqual({
        reserved: 3 * PICTURE_RESERVE,
        actual: 0,
      });
      expect(await spendRow('try-on:day:2026-11-11')).toEqual({
        reserved: 3 * PICTURE_RESERVE,
        actual: 0,
      });
      expect(await usageRow(userId, 'day:2026-11-11', 'try-on')).toEqual({
        used: 0,
        reserved: 3,
      });
    });

    it('is also stopped by the overall budget, and leaves the other functions their room', async () => {
      const userId = await newUser();
      const ai = policy({
        dailyMicroUsd: PICTURE_RESERVE + OUTFIT_RESERVE,
        tryOnDailyMicroUsd: 10 * PICTURE_RESERVE,
      });

      expect(await reserveTryOn(userId, ai)).toBeNull();
      expect(await reserveTryOn(userId, ai)).toMatchObject({
        kind: 'spend',
        period: { period: 'day:2026-11-11' },
      });
      expect(await reserveOutfit(userId, ai)).toBeNull();
    });

    it('releases the whole reserve from both budgets when no picture was made', async () => {
      const userId = await newUser();
      const ai = policy({});
      await reserveTryOn(userId, ai);

      await usage.settle(
        userId,
        usageWindows('try-on', ai, now).map((window) => ({
          window,
          counted: false,
        })),
        spendPeriods(ai, now, 'try-on'),
        PICTURE_RESERVE,
        0,
      );

      for (const period of ['day:2026-11-11', 'try-on:day:2026-11-11'])
        expect(await spendRow(period)).toEqual({ reserved: 0, actual: 0 });
      expect(await usageRow(userId, 'day:2026-11-11', 'try-on')).toEqual({
        used: 0,
        reserved: 0,
      });
    });
  });

  describe('UsageRepository.settle', () => {
    it('turns an answered call into used quota and real spend', async () => {
      const userId = await newUser();
      const ai = policy({});
      const windows = usageWindows('outfit-choice', ai, now);
      await reserveOutfit(userId, ai);

      await usage.settle(
        userId,
        windows.map((window) => ({ window, counted: true })),
        spendPeriods(ai, now),
        OUTFIT_RESERVE,
        4_900,
      );

      expect(await usageRow(userId, 'day:2026-11-11')).toEqual({
        used: 1,
        reserved: 0,
      });
      expect(await spendRow('day:2026-11-11')).toEqual({
        reserved: 0,
        actual: 4_900,
      });
      expect(await spendRow('month:2026-11')).toEqual({
        reserved: 0,
        actual: 4_900,
      });
    });

    it('gives the slot back when the call is released', async () => {
      const userId = await newUser();
      const ai = policy({ dailyLimit: 1 });
      const windows = usageWindows('outfit-choice', ai, now);
      await reserveOutfit(userId, ai);

      await usage.settle(
        userId,
        windows.map((window) => ({ window, counted: false })),
        spendPeriods(ai, now),
        OUTFIT_RESERVE,
        0,
      );

      expect(await usageRow(userId, 'day:2026-11-11')).toEqual({
        used: 0,
        reserved: 0,
      });
      expect(await reserveOutfit(userId, ai)).toBeNull();
    });

    it('keeps refusing once used calls reach the limit', async () => {
      const userId = await newUser();
      const ai = policy({ dailyLimit: 2 });
      const windows = usageWindows('outfit-choice', ai, now);
      for (let call = 0; call < 2; call += 1) {
        await reserveOutfit(userId, ai);
        await usage.settle(
          userId,
          windows.map((window) => ({ window, counted: true })),
          spendPeriods(ai, now),
          OUTFIT_RESERVE,
          4_900,
        );
      }

      expect(await reserveOutfit(userId, ai)).toMatchObject({ kind: 'usage' });
    });

    it('reports what is committed against each cap', async () => {
      const userId = await newUser();
      const ai = policy({});
      await reserveOutfit(userId, ai);
      await reserveOutfit(userId, ai);
      await usage.settle(
        userId,
        usageWindows('outfit-choice', ai, now).map((window) => ({
          window,
          counted: true,
        })),
        spendPeriods(ai, now),
        OUTFIT_RESERVE,
        5_000,
      );

      const committed = await usage.readCommittedSpend([
        'day:2026-11-11',
        'month:2026-11',
        'day:2026-11-12',
      ]);

      expect(Object.fromEntries(committed)).toEqual({
        'day:2026-11-11': 22_000,
        'month:2026-11': 22_000,
      });
    });
  });

  describe('IdempotencyRepository', () => {
    const key = 'retry-key-0123456789';

    it('gives the key to exactly one of 20 simultaneous requests', async () => {
      const userId = await newUser();

      const acquired = await Promise.all(
        Array.from({ length: 20 }, () =>
          keys.acquire(userId, key, 'outfit-choice', 'hash-a'),
        ),
      );

      expect(acquired.filter(Boolean)).toHaveLength(1);
    });

    it('keeps the same key of two people apart', async () => {
      const [ana, beto] = [await newUser(), await newUser()];

      expect(await keys.acquire(ana, key, 'outfit-choice', 'hash-a')).toBe(
        true,
      );
      expect(await keys.acquire(beto, key, 'outfit-choice', 'hash-a')).toBe(
        true,
      );
    });

    it('lets a failed attempt be retried only with the same content', async () => {
      const userId = await newUser();
      await keys.acquire(userId, key, 'outfit-choice', 'hash-a');
      await keys.fail(userId, key);

      expect(await keys.acquire(userId, key, 'outfit-choice', 'hash-b')).toBe(
        false,
      );
      expect(
        await keys.acquire(userId, key, 'garment-analysis', 'hash-a'),
      ).toBe(false);
      expect(await keys.acquire(userId, key, 'outfit-choice', 'hash-a')).toBe(
        true,
      );
    });

    it('keeps a completed request closed and returns what was kept', async () => {
      const userId = await newUser();
      await keys.acquire(userId, key, 'outfit-choice', 'hash-a');
      await keys.complete(userId, key, { index: 2 });

      expect(await keys.acquire(userId, key, 'outfit-choice', 'hash-a')).toBe(
        false,
      );
      expect(await keys.find(userId, key)).toEqual({
        function: 'outfit-choice',
        requestHash: 'hash-a',
        state: 'completed',
        response: { index: 2 },
      });
    });

    it('stores no answer when none is to be kept', async () => {
      const userId = await newUser();
      await keys.acquire(userId, key, 'garment-analysis', 'hash-a');

      await keys.complete(userId, key, null);

      expect((await keys.find(userId, key))?.response).toBeNull();
    });

    it('does not let a late failure overwrite a completed request', async () => {
      const userId = await newUser();
      await keys.acquire(userId, key, 'outfit-choice', 'hash-a');
      await keys.complete(userId, key, { index: 2 });

      await keys.fail(userId, key);

      expect((await keys.find(userId, key))?.state).toBe('completed');
    });

    it('frees a key once it expires, forgetting the earlier answer', async () => {
      const userId = await newUser();
      await keys.acquire(userId, key, 'outfit-choice', 'hash-a');
      await keys.complete(userId, key, { index: 2 });
      await owner.query(
        "UPDATE idempotency_keys SET expires_at = now() - interval '1 minute'",
      );

      expect(await keys.acquire(userId, key, 'outfit-choice', 'hash-b')).toBe(
        true,
      );
      expect(await keys.find(userId, key)).toMatchObject({
        state: 'in_progress',
        response: null,
      });
    });
  });

  describe('IdempotencyRepository with a lease', () => {
    const key = 'tryon-Ab3dEf6hIj9kLm2n';
    const secondsLeft = async (userId: string) =>
      Number(
        (
          await owner.query<{ seconds: string }>(
            'SELECT extract(epoch FROM expires_at - now()) AS seconds FROM idempotency_keys WHERE user_id = $1',
            [userId],
          )
        ).rows[0].seconds,
      );

    it('holds an unfinished attempt only for its lease', async () => {
      const userId = await newUser();
      await keys.acquire(userId, key, 'try-on', 'hash-a', 180);

      expect(await keys.acquire(userId, key, 'try-on', 'hash-a', 180)).toBe(
        false,
      );
      expect(await secondsLeft(userId)).toBeLessThanOrEqual(180);
    });

    it('lets an attempt abandoned past its lease be taken over', async () => {
      const userId = await newUser();
      await keys.acquire(userId, key, 'try-on', 'hash-a', 180);
      await owner.query(
        "UPDATE idempotency_keys SET expires_at = now() - interval '1 second'",
      );

      expect(await keys.acquire(userId, key, 'try-on', 'hash-a', 180)).toBe(
        true,
      );
    });

    it('remembers a finished key for the full day, beyond the lease', async () => {
      const userId = await newUser();
      await keys.acquire(userId, key, 'try-on', 'hash-a', 180);

      await keys.complete(userId, key, null);

      expect(await secondsLeft(userId)).toBeGreaterThan(23 * 3_600);
      expect(await keys.acquire(userId, key, 'try-on', 'hash-a', 180)).toBe(
        false,
      );
      expect(await keys.find(userId, key)).toMatchObject({
        state: 'completed',
        response: null,
      });
    });
  });

  describe('ConsentsRepository', () => {
    it('keeps the permissions of two people apart', async () => {
      const [ana, beto] = [await newUser(), await newUser()];

      await consents.grant(ana, 'garment-analysis', 'openai');

      expect(await consents.findActive(ana)).toHaveLength(1);
      expect(await consents.findActive(beto)).toEqual([]);
    });

    it('keeps the first instant when the permission is granted twice', async () => {
      const userId = await newUser();
      await consents.grant(userId, 'garment-analysis', 'openai');
      const [first] = await consents.findActive(userId);

      await consents.grant(userId, 'garment-analysis', 'openai');

      expect(await consents.findActive(userId)).toEqual([first]);
    });

    it('withdraws a permission and records a new instant when granted again', async () => {
      const userId = await newUser();
      await consents.grant(userId, 'garment-analysis', 'openai');
      await owner.query(
        "UPDATE ai_consents SET granted_at = now() - interval '1 day'",
      );
      const [first] = await consents.findActive(userId);

      await consents.revoke(userId, 'garment-analysis');
      expect(await consents.findActive(userId)).toEqual([]);

      await consents.grant(userId, 'garment-analysis', 'openai');
      const [again] = await consents.findActive(userId);
      expect(again.grantedAt.getTime()).toBeGreaterThan(
        first.grantedAt.getTime(),
      );
    });

    it('withdraws only the function that was named', async () => {
      const userId = await newUser();
      await consents.grant(userId, 'garment-analysis', 'openai');
      await consents.grant(userId, 'outfit-choice', 'anthropic');

      await consents.revoke(userId, 'outfit-choice');

      expect(
        (await consents.findActive(userId)).map((row) => row.function),
      ).toEqual(['garment-analysis']);
    });
  });

  describe('deletion', () => {
    const seed = async (userId: string) => {
      await consents.grant(userId, 'garment-analysis', 'openai');
      await reserveOutfit(userId, policy({}));
      await keys.acquire(
        userId,
        'retry-key-0123456789',
        'outfit-choice',
        'hash-a',
      );
    };
    const owned = async (userId: string) => [
      await count('ai_consents', userId),
      await count('ai_usage', userId),
      await count('idempotency_keys', userId),
    ];

    it('refuses to erase the data of an account that did not ask for it', async () => {
      const userId = await newUser();
      await seed(userId);

      await expect(users.erasePersonalData(userId)).rejects.toThrow(
        /has not requested deletion/,
      );
      expect(await owned(userId)).toEqual([1, 3, 1]);
    });

    it('erases everything the person owns and nothing of anyone else', async () => {
      const [leaving, staying] = [await newUser(), await newUser()];
      await seed(leaving);
      await seed(staying);
      await users.markDeletionRequested(leaving);

      await users.erasePersonalData(leaving);

      expect(await owned(leaving)).toEqual([0, 0, 0]);
      expect(await owned(staying)).toEqual([1, 3, 1]);
    });

    it('leaves no orphan row when the tombstone is purged', async () => {
      const userId = await newUser();
      await users.markDeletionRequested(userId);
      await users.markIdentityDeleted(userId);
      await seed(userId);
      await owner.query(
        "UPDATE users SET identity_deleted_at = now() - interval '25 hours'",
      );

      await users.purgeDeletedAccounts(24);

      expect(await owned(userId)).toEqual([0, 0, 0]);
    });

    it('purges operational rows only once they expire', async () => {
      const userId = await newUser();
      await seed(userId);
      // The rows were reserved at a fixed date; the purge reads the real clock.
      await owner.query(
        "UPDATE ai_usage SET expires_at = now() + interval '1 day' WHERE period NOT LIKE 'minute:%'",
      );
      await owner.query(
        "UPDATE ai_spend SET expires_at = now() + interval '1 day'",
      );
      await owner.query(
        "UPDATE ai_usage SET expires_at = now() - interval '1 minute' WHERE period LIKE 'minute:%'",
      );

      expect(await usage.purgeExpiredRows()).toBe(1);
      expect(await owned(userId)).toEqual([1, 2, 1]);
      expect(await spendRow('day:2026-11-11')).toBeDefined();
    });

    it.each(['ai_consents', 'ai_usage', 'ai_spend', 'idempotency_keys'])(
      'cannot delete from %s directly',
      async (table) => {
        await expect(
          prisma.$executeRawUnsafe(`DELETE FROM ${table}`),
        ).rejects.toThrow(/permission denied/);
      },
    );
  });
});

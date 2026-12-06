import type { ConfigService } from '@nestjs/config';
import { mock } from 'jest-mock-extended';
import type { AiConfig, AppConfig } from '../../config/configuration';
import { SafeLogger } from '../../shared/logging/safe-logger';
import { spendPeriods, usageWindows } from './usage.periods';
import { UsageRepository } from './usage.repository';
import { UsageService } from './usage.service';

const userId = '6f0c2f4e-8a55-4c1b-9d3e-2b7a1c9e4f10';
const now = new Date('2026-11-11T12:34:20Z');
const ai = {
  ratePerMinute: 6,
  budget: { dailyMicroUsd: 2_000_000, monthlyMicroUsd: 20_000_000 },
  functions: {
    'garment-analysis': {
      dailyLimit: 30,
      monthlyLimit: 150,
      reserveMicroUsd: 2_000,
    },
    'outfit-choice': {
      dailyLimit: 10,
      monthlyLimit: 100,
      reserveMicroUsd: 17_000,
    },
  },
  tryOn: {
    dailyLimit: 10,
    monthlyLimit: 40,
    reserveMicroUsd: 300_000,
    budget: { dailyMicroUsd: 1_500_000, monthlyMicroUsd: 6_000_000 },
  },
} as unknown as AiConfig;

describe('usage periods', () => {
  it('counts the rate across functions and the quotas per function', () => {
    const windows = usageWindows('outfit-choice', ai, now);

    expect(
      windows.map(({ function: fn, period, limit }) => [fn, period, limit]),
    ).toEqual([
      ['all', 'minute:2026-11-11T12:34', 6],
      ['outfit-choice', 'day:2026-11-11', 10],
      ['outfit-choice', 'month:2026-11', 100],
    ]);
  });

  it('resets each window at its UTC boundary', () => {
    const [minute, day, month] = usageWindows('outfit-choice', ai, now);

    expect(minute.resetsAt).toEqual(new Date('2026-11-11T12:35:00Z'));
    expect(day.resetsAt).toEqual(new Date('2026-11-12T00:00:00Z'));
    expect(month.resetsAt).toEqual(new Date('2026-12-01T00:00:00Z'));
  });

  it('rolls December over into January of the next year', () => {
    const newYearsEve = new Date('2026-12-31T23:59:59Z');
    const [, day, month] = usageWindows('outfit-choice', ai, newYearsEve);

    expect(day.resetsAt).toEqual(new Date('2027-01-01T00:00:00Z'));
    expect(month.resetsAt).toEqual(new Date('2027-01-01T00:00:00Z'));
  });

  it('keeps each row past the end of its window', () => {
    for (const window of usageWindows('garment-analysis', ai, now))
      expect(window.expiresAt.getTime()).toBeGreaterThan(
        window.resetsAt.getTime(),
      );
  });

  it('caps the spend by day and by month', () => {
    expect(
      spendPeriods(ai, now).map((period) => [
        period.period,
        period.capMicroUsd,
      ]),
    ).toEqual([
      ['day:2026-11-11', 2_000_000],
      ['month:2026-11', 20_000_000],
    ]);
  });

  it('caps the fitting room twice: by the overall budget and by its own', () => {
    expect(
      spendPeriods(ai, now, 'try-on').map((period) => [
        period.period,
        period.capMicroUsd,
      ]),
    ).toEqual([
      ['day:2026-11-11', 2_000_000],
      ['month:2026-11', 20_000_000],
      ['try-on:day:2026-11-11', 1_500_000],
      ['try-on:month:2026-11', 6_000_000],
    ]);
  });

  it('counts the fitting room with its own quota, inside the shared rate', () => {
    expect(
      usageWindows('try-on', ai, now).map((window) => [
        window.function,
        window.kind,
        window.limit,
      ]),
    ).toEqual([
      ['all', 'minute', 6],
      ['try-on', 'day', 10],
      ['try-on', 'month', 40],
    ]);
  });
});

describe('UsageService', () => {
  const usage = mock<UsageRepository>();
  const config = mock<ConfigService<AppConfig, true>>();
  const logger = mock<SafeLogger>();
  const service = new UsageService(usage, config, logger);
  const windows = usageWindows('outfit-choice', ai, now);
  const spend = spendPeriods(ai, now);

  beforeEach(() => {
    jest.resetAllMocks();
    config.get.mockReturnValue(ai);
    usage.reserve.mockResolvedValue(null);
  });

  it('reserves the function’s estimate against every window and cap', async () => {
    const reservation = await service.reserve(userId, 'outfit-choice', now);

    expect(usage.reserve).toHaveBeenCalledWith(userId, windows, spend, 17_000);
    expect(reservation).toEqual({
      userId,
      windows,
      spend,
      reservedMicroUsd: 17_000,
    });
  });

  it.each([
    ['minute', 0, 'RATE_LIMITED', 40],
    ['day', 1, 'QUOTA_EXCEEDED', 41_140],
    ['month', 2, 'QUOTA_EXCEEDED', 1_682_740],
  ] as const)(
    'refuses with 429 and the wait when the %s window is full',
    async (_kind, index, code, retryAfterSeconds) => {
      usage.reserve.mockResolvedValue({
        kind: 'usage',
        window: windows[index],
      });

      await expect(
        service.reserve(userId, 'outfit-choice', now),
      ).rejects.toMatchObject({ code, retryAfterSeconds });
      await expect(
        service.reserve(userId, 'outfit-choice', now),
      ).rejects.toHaveProperty('status', 429);
    },
  );

  it('refuses with 503 when the spend cap is reached', async () => {
    usage.reserve.mockResolvedValue({ kind: 'spend', period: spend[0] });

    await expect(
      service.reserve(userId, 'outfit-choice', now),
    ).rejects.toMatchObject({ code: 'AI_BUDGET_EXHAUSTED', status: 503 });
  });

  it('counts an answered call in every window', async () => {
    const reservation = await service.reserve(userId, 'outfit-choice', now);

    await service.settle(reservation, { counted: true, actualMicroUsd: 4_900 });

    expect(usage.settle).toHaveBeenCalledWith(
      userId,
      windows.map((window) => ({ window, counted: true })),
      spend,
      17_000,
      4_900,
    );
  });

  it('gives the quota back for a failed call but still counts the attempt in the rate', async () => {
    const reservation = await service.reserve(userId, 'outfit-choice', now);

    await service.settle(reservation, { counted: false, actualMicroUsd: 0 });

    const [, settled] = usage.settle.mock.calls[0];
    expect(
      settled.map(({ window, counted }) => [window.kind, counted]),
    ).toEqual([
      ['minute', true],
      ['day', false],
      ['month', false],
    ]);
  });

  it('never books a fraction or a negative amount', async () => {
    const reservation = await service.reserve(userId, 'outfit-choice', now);

    await service.settle(reservation, { counted: true, actualMicroUsd: 12.2 });
    await service.settle(reservation, { counted: true, actualMicroUsd: -5 });

    expect(usage.settle.mock.calls.map((call) => call[4])).toEqual([13, 0]);
  });

  it.each([
    ['has room in both caps', { 'day:2026-11-11': 1_000_000 }, true],
    ['has no call booked yet', {}, true],
    ['would pass the daily cap', { 'day:2026-11-11': 1_990_000 }, false],
    ['would pass the monthly cap', { 'month:2026-11': 19_990_000 }, false],
  ])(
    'knows whether one more call fits when it %s',
    async (_case, committed, fits) => {
      usage.readCommittedSpend.mockResolvedValue(
        new Map(Object.entries(committed)),
      );

      await expect(service.hasBudgetFor('outfit-choice', now)).resolves.toBe(
        fits,
      );
    },
  );

  it('reports how many expired rows the cleanup removed', async () => {
    usage.purgeExpiredRows.mockResolvedValue(7);

    await expect(service.runCleanup()).resolves.toEqual({ purged: 7 });
  });
});

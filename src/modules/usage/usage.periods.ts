import type { AiConfig } from '../../config/configuration';
import {
  TRY_ON_FUNCTION,
  type MeteredFunction,
} from '../../shared/ai/ai-function';

export interface UsageWindow {
  /** 'all' for the rate window, which covers every function together. */
  function: MeteredFunction | 'all';
  period: string;
  limit: number;
  kind: 'minute' | 'day' | 'month';
  /** When the window ends and a refused person can try again. */
  resetsAt: Date;
  expiresAt: Date;
}

export interface SpendPeriod {
  period: string;
  capMicroUsd: number;
  resetsAt: Date;
  expiresAt: Date;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

function nextMinute(now: Date): Date {
  return new Date(Math.floor(now.getTime() / 60_000) * 60_000 + 60_000);
}

function nextDay(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
  );
}

function nextMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

const after = (date: Date, ms: number) => new Date(date.getTime() + ms);

/** The limits and the reserve of a function, wherever its settings live. */
export function meteringOf(
  fn: MeteredFunction,
  ai: AiConfig,
): { dailyLimit: number; monthlyLimit: number; reserveMicroUsd: number } {
  return fn === TRY_ON_FUNCTION ? ai.tryOn : ai.functions[fn];
}

export const dayPeriod = (now: Date) => `day:${now.toISOString().slice(0, 10)}`;
export const monthPeriod = (now: Date) =>
  `month:${now.toISOString().slice(0, 7)}`;

/** Windows are UTC and fixed: every instance computes the same keys. */
export function usageWindows(
  fn: MeteredFunction,
  ai: AiConfig,
  now: Date,
): UsageWindow[] {
  const limits = meteringOf(fn, ai);
  return [
    {
      function: 'all',
      period: `minute:${now.toISOString().slice(0, 16)}`,
      limit: ai.ratePerMinute,
      kind: 'minute',
      resetsAt: nextMinute(now),
      expiresAt: after(nextMinute(now), HOUR_MS),
    },
    {
      function: fn,
      period: dayPeriod(now),
      limit: limits.dailyLimit,
      kind: 'day',
      resetsAt: nextDay(now),
      expiresAt: after(nextDay(now), 2 * DAY_MS),
    },
    {
      function: fn,
      period: monthPeriod(now),
      limit: limits.monthlyLimit,
      kind: 'month',
      resetsAt: nextMonth(now),
      expiresAt: after(nextMonth(now), 7 * DAY_MS),
    },
  ];
}

/**
 * Every function spends from the overall budget. The fitting room also has
 * its own, smaller one: a picture costs many times what a text answer does,
 * and it must not be able to use up what the other functions need.
 */
export function spendPeriods(
  ai: AiConfig,
  now: Date,
  fn?: MeteredFunction,
): SpendPeriod[] {
  const periods = (
    prefix: string,
    budget: { dailyMicroUsd: number; monthlyMicroUsd: number },
  ): SpendPeriod[] => [
    {
      period: `${prefix}${dayPeriod(now)}`,
      capMicroUsd: budget.dailyMicroUsd,
      resetsAt: nextDay(now),
      expiresAt: after(nextDay(now), 35 * DAY_MS),
    },
    {
      period: `${prefix}${monthPeriod(now)}`,
      capMicroUsd: budget.monthlyMicroUsd,
      resetsAt: nextMonth(now),
      expiresAt: after(nextMonth(now), 400 * DAY_MS),
    },
  ];
  return fn === TRY_ON_FUNCTION
    ? [
        ...periods('', ai.budget),
        ...periods(`${TRY_ON_FUNCTION}:`, ai.tryOn.budget),
      ]
    : periods('', ai.budget);
}

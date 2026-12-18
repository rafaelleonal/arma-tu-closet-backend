import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../shared/database/prisma.service';
import type { SpendPeriod, UsageWindow } from './usage.periods';

export type ReservationRefusal =
  | { kind: 'usage'; window: UsageWindow }
  | { kind: 'spend'; period: SpendPeriod };

class ReservationRefused extends Error {
  constructor(public readonly refusal: ReservationRefusal) {
    super('Reservation refused');
  }
}

const TRANSACTION_OPTIONS = { maxWait: 5_000, timeout: 10_000 };

@Injectable()
export class UsageRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * All or nothing. Each counter is checked and incremented by one statement,
   * so two concurrent calls can never both take the last slot, and a refusal
   * on a later counter rolls back the ones already taken.
   */
  async reserve(
    userId: string,
    windows: UsageWindow[],
    spend: SpendPeriod[],
    amountMicroUsd: number,
  ): Promise<ReservationRefusal | null> {
    try {
      await this.prisma.$transaction(async (tx) => {
        for (const window of windows) {
          const taken = await tx.$queryRaw<unknown[]>`
            INSERT INTO ai_usage (user_id, function, period, reserved, expires_at)
            VALUES (${userId}::uuid, ${window.function}, ${window.period}, 1,
                    ${window.expiresAt})
            ON CONFLICT (user_id, function, period) DO UPDATE
            SET reserved = ai_usage.reserved + 1
            WHERE ai_usage.used + ai_usage.reserved < CASE
              WHEN ${window.function === 'try-on'}::boolean THEN COALESCE((
                SELECT CASE
                  WHEN ${window.kind}::text = 'day' THEN try_on_daily_limit
                  WHEN ${window.kind}::text = 'month'
                    AND try_on_daily_limit = 20 AND try_on_monthly_until > statement_timestamp()
                    THEN try_on_monthly_limit
                END
                FROM users WHERE id = ${userId}::uuid
                  AND deletion_requested_at IS NULL AND identity_deleted_at IS NULL
              ), ${window.limit}::int)
              ELSE ${window.limit}::int END
            RETURNING 1 AS taken`;
          if (taken.length === 0)
            throw new ReservationRefused({ kind: 'usage', window });
        }
        for (const period of spend) {
          const fits = amountMicroUsd <= period.capMicroUsd;
          const taken = fits
            ? await tx.$queryRaw<unknown[]>`
                INSERT INTO ai_spend (period, reserved_microusd, expires_at)
                VALUES (${period.period}, ${amountMicroUsd}::bigint,
                        ${period.expiresAt})
                ON CONFLICT (period) DO UPDATE
                SET reserved_microusd =
                  ai_spend.reserved_microusd + ${amountMicroUsd}::bigint
                WHERE ai_spend.reserved_microusd + ai_spend.actual_microusd
                  + ${amountMicroUsd}::bigint <= ${period.capMicroUsd}::bigint
                RETURNING 1 AS taken`
            : [];
          if (taken.length === 0)
            throw new ReservationRefused({ kind: 'spend', period });
        }
      }, TRANSACTION_OPTIONS);
      return null;
    } catch (error) {
      if (error instanceof ReservationRefused) return error.refusal;
      throw error;
    }
  }

  /**
   * Turns a reservation into its real outcome: a counted window moves from
   * reserved to used, a released one just frees the slot, and the spend
   * replaces the estimate with what the provider reported.
   */
  async settle(
    userId: string,
    windows: { window: UsageWindow; counted: boolean }[],
    spend: SpendPeriod[],
    reservedMicroUsd: number,
    actualMicroUsd: number,
  ): Promise<void> {
    await this.prisma.$transaction([
      ...windows.map(({ window, counted }) => {
        const usedIncrement = counted ? 1 : 0;
        return this.prisma.$executeRaw`
          UPDATE ai_usage
          SET reserved = GREATEST(reserved - 1, 0),
              used = used + ${usedIncrement}::int
          WHERE user_id = ${userId}::uuid AND function = ${window.function}
            AND period = ${window.period}`;
      }),
      ...spend.map(
        (period) => this.prisma.$executeRaw`
          UPDATE ai_spend
          SET reserved_microusd =
                GREATEST(reserved_microusd - ${reservedMicroUsd}::bigint, 0),
              actual_microusd = actual_microusd + ${actualMicroUsd}::bigint
          WHERE period = ${period.period}`,
      ),
    ]);
  }

  /** Reserved plus actual, per period. A period without calls has no row. */
  async readCommittedSpend(periods: string[]): Promise<Map<string, number>> {
    const rows = await this.prisma.ai_spend.findMany({
      where: { period: { in: periods } },
      select: { period: true, reserved_microusd: true, actual_microusd: true },
    });
    return new Map(
      rows.map((row) => [
        row.period,
        Number(row.reserved_microusd + row.actual_microusd),
      ]),
    );
  }

  /** The runtime role cannot DELETE; the database function owns the removal. */
  async purgeExpiredRows(): Promise<number> {
    const [result] = await this.prisma.$queryRaw<{ purged: number }[]>`
      SELECT purge_expired_operational_rows() AS purged`;
    return result.purged;
  }
}

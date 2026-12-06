import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../shared/database/prisma.service';

export type IdempotencyState = 'in_progress' | 'completed' | 'failed';

export interface IdempotencyRecord {
  function: string;
  requestHash: string;
  state: IdempotencyState;
  response: unknown;
}

export const IDEMPOTENCY_TTL_HOURS = 24;
const IDEMPOTENCY_TTL_SECONDS = IDEMPOTENCY_TTL_HOURS * 3_600;

@Injectable()
export class IdempotencyRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * One statement decides who owns the key. A new key is taken; an expired
   * one, or a failed attempt with the same content, is taken over. Anything
   * else leaves the row untouched and returns false. `leaseSeconds` is how
   * long the attempt may stay unfinished before the key can be taken over.
   */
  async acquire(
    userId: string,
    key: string,
    fn: string,
    requestHash: string,
    leaseSeconds: number = IDEMPOTENCY_TTL_SECONDS,
  ): Promise<boolean> {
    const acquired = await this.prisma.$queryRaw<unknown[]>`
      INSERT INTO idempotency_keys
        (user_id, key, function, request_hash, state, expires_at)
      VALUES (${userId}::uuid, ${key}, ${fn}, ${requestHash}, 'in_progress',
              now() + make_interval(secs => ${leaseSeconds}::int))
      ON CONFLICT (user_id, key) DO UPDATE
      SET function = EXCLUDED.function,
          request_hash = EXCLUDED.request_hash,
          state = 'in_progress',
          response = NULL,
          expires_at = EXCLUDED.expires_at
      WHERE idempotency_keys.expires_at < now()
         OR (idempotency_keys.state = 'failed'
             AND idempotency_keys.function = EXCLUDED.function
             AND idempotency_keys.request_hash = EXCLUDED.request_hash)
      RETURNING 1 AS acquired`;
    return acquired.length > 0;
  }

  async find(userId: string, key: string): Promise<IdempotencyRecord | null> {
    const row = await this.prisma.idempotency_keys.findUnique({
      where: { user_id_key: { user_id: userId, key } },
      select: {
        function: true,
        request_hash: true,
        state: true,
        response: true,
      },
    });
    if (!row) return null;
    return {
      function: row.function,
      requestHash: row.request_hash,
      state: row.state as IdempotencyState,
      response: row.response,
    };
  }

  /**
   * `response` is null whenever the answer derives from a photo. A finished
   * key is remembered for the full period, whatever lease it was taken with.
   */
  async complete(
    userId: string,
    key: string,
    response: Prisma.InputJsonValue | null,
  ): Promise<void> {
    const kept = response === null ? null : JSON.stringify(response);
    await this.prisma.$executeRaw`
      UPDATE idempotency_keys
      SET state = 'completed',
          response = ${kept}::jsonb,
          expires_at = now() + make_interval(hours => ${IDEMPOTENCY_TTL_HOURS}::int)
      WHERE user_id = ${userId}::uuid AND key = ${key}
        AND state = 'in_progress'`;
  }

  async fail(userId: string, key: string): Promise<void> {
    await this.prisma.idempotency_keys.updateMany({
      where: { user_id: userId, key, state: 'in_progress' },
      data: { state: 'failed' },
    });
  }
}

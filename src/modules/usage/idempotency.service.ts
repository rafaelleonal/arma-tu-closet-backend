import { createHash } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { MeteredFunction } from '../../shared/ai/ai-function';
import { AppException } from '../../shared/errors/app.exception';
import { IdempotencyRepository } from './idempotency.repository';

export type IdempotencyClaim =
  { status: 'acquired' } | { status: 'replay'; response: unknown };

const KEY_FORMAT = /^[A-Za-z0-9_-]{16,128}$/;

export function hashRequest(fn: MeteredFunction, body: unknown): string {
  return createHash('sha256')
    .update(`${fn}\n${JSON.stringify(body)}`)
    .digest('hex');
}

/**
 * A retry with the same Idempotency-Key never charges twice: it gets the
 * earlier answer when one was kept, or a conflict that tells an attempt
 * still running (`REQUEST_IN_PROGRESS`) from one that already ended and
 * whose answer was not kept (`ALREADY_PROCESSED`).
 */
@Injectable()
export class IdempotencyService {
  constructor(private readonly keys: IdempotencyRepository) {}

  async begin(
    userId: string,
    rawKey: unknown,
    fn: MeteredFunction,
    body: unknown,
    /**
     * How long an attempt may hold the key before it counts as abandoned.
     * Set by a slow function, so a process that died mid-call does not leave
     * the key "in progress" for a whole day.
     */
    leaseSeconds?: number,
  ): Promise<{ key: string; claim: IdempotencyClaim }> {
    if (typeof rawKey !== 'string' || !KEY_FORMAT.test(rawKey))
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'IDEMPOTENCY_KEY_REQUIRED',
      );
    const requestHash = hashRequest(fn, body);
    if (await this.keys.acquire(userId, rawKey, fn, requestHash, leaseSeconds))
      return { key: rawKey, claim: { status: 'acquired' } };

    const existing = await this.keys.find(userId, rawKey);
    if (!existing || existing.state !== 'completed') {
      const sameRequest =
        !existing ||
        (existing.function === fn && existing.requestHash === requestHash);
      throw conflict(
        sameRequest ? 'REQUEST_IN_PROGRESS' : 'IDEMPOTENCY_KEY_CONFLICT',
      );
    }
    if (existing.function !== fn || existing.requestHash !== requestHash)
      throw conflict('IDEMPOTENCY_KEY_CONFLICT');
    if (existing.response === null) throw conflict('ALREADY_PROCESSED');
    return {
      key: rawKey,
      claim: { status: 'replay', response: existing.response },
    };
  }

  complete(
    userId: string,
    key: string,
    response: Prisma.InputJsonValue | null,
  ): Promise<void> {
    return this.keys.complete(userId, key, response);
  }

  /** Nothing was charged, so the same key may be used to try again. */
  fail(userId: string, key: string): Promise<void> {
    return this.keys.fail(userId, key);
  }
}

function conflict(
  code:
    'REQUEST_IN_PROGRESS' | 'IDEMPOTENCY_KEY_CONFLICT' | 'ALREADY_PROCESSED',
): AppException {
  return new AppException(HttpStatus.CONFLICT, code);
}

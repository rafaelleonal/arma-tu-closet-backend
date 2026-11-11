import { Body, HttpStatus, type PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';
import { AppException } from '../errors/app.exception';

/** Zod's issues can quote the input, so they never reach the response. */
export class ZodBodyPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const parsed = this.schema.safeParse(value);
    if (!parsed.success)
      throw new AppException(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED');
    return parsed.data;
  }
}

/** A body validated by a strict schema shared, in shape, with the app. */
export const ZodBody = <T>(schema: ZodType<T>) => Body(new ZodBodyPipe(schema));

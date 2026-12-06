import { mock } from 'jest-mock-extended';
import { IdempotencyRepository } from './idempotency.repository';
import { hashRequest, IdempotencyService } from './idempotency.service';

const userId = '6f0c2f4e-8a55-4c1b-9d3e-2b7a1c9e4f10';
const key = '0f8fad5b-d9cb-469f-a165-70867728950e';
const body = { index: 1 };
const requestHash = hashRequest('outfit-choice', body);

describe('IdempotencyService', () => {
  const keys = mock<IdempotencyRepository>();
  const service = new IdempotencyService(keys);
  const begin = (rawKey: unknown = key, sentBody: unknown = body) =>
    service.begin(userId, rawKey, 'outfit-choice', sentBody);

  beforeEach(() => {
    jest.resetAllMocks();
    keys.acquire.mockResolvedValue(false);
  });

  it('lets the first request with a key go ahead', async () => {
    keys.acquire.mockResolvedValue(true);

    await expect(begin()).resolves.toEqual({
      key,
      claim: { status: 'acquired' },
    });
    expect(keys.acquire).toHaveBeenCalledWith(
      userId,
      key,
      'outfit-choice',
      requestHash,
      undefined,
    );
  });

  it('holds the key only for the lease a slow function asks for', async () => {
    keys.acquire.mockResolvedValue(true);

    await service.begin(userId, key, 'try-on', body, 180);

    expect(keys.acquire).toHaveBeenCalledWith(
      userId,
      key,
      'try-on',
      hashRequest('try-on', body),
      180,
    );
  });

  it.each([undefined, '', 'short', 'has spaces in the key!!', 'a'.repeat(129)])(
    'asks for a usable key instead of %p',
    async (rawKey) => {
      await expect(
        service.begin(userId, rawKey, 'outfit-choice', body),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
      expect(keys.acquire).not.toHaveBeenCalled();
    },
  );

  it('answers a retry with the earlier result when one was kept', async () => {
    keys.find.mockResolvedValue({
      function: 'outfit-choice',
      requestHash,
      state: 'completed',
      response: { index: 2 },
    });

    await expect(begin()).resolves.toEqual({
      key,
      claim: { status: 'replay', response: { index: 2 } },
    });
  });

  it('answers a retry with a conflict when the result was not kept', async () => {
    keys.find.mockResolvedValue({
      function: 'outfit-choice',
      requestHash,
      state: 'completed',
      response: null,
    });

    await expect(begin()).rejects.toMatchObject({ code: 'ALREADY_PROCESSED' });
  });

  it('refuses a second request while the first is still running', async () => {
    keys.find.mockResolvedValue({
      function: 'outfit-choice',
      requestHash,
      state: 'in_progress',
      response: null,
    });

    await expect(begin()).rejects.toMatchObject({
      code: 'REQUEST_IN_PROGRESS',
    });
  });

  it.each(['in_progress', 'completed', 'failed'] as const)(
    'refuses a key reused with different content while it is %s',
    async (state) => {
      keys.find.mockResolvedValue({
        function: 'outfit-choice',
        requestHash,
        state,
        response: { index: 2 },
      });

      await expect(begin(key, { index: 3 })).rejects.toMatchObject({
        code: 'IDEMPOTENCY_KEY_CONFLICT',
      });
    },
  );

  it('refuses a key that was used for another function', async () => {
    keys.find.mockResolvedValue({
      function: 'garment-analysis',
      requestHash,
      state: 'completed',
      response: null,
    });

    await expect(begin()).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_CONFLICT',
    });
  });

  it('hashes the content, so the same photo under another function differs', () => {
    expect(hashRequest('garment-analysis', body)).not.toBe(requestHash);
    expect(hashRequest('outfit-choice', { index: 1 })).toBe(requestHash);
    expect(requestHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

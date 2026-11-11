import type { ConfigService } from '@nestjs/config';
import { mock } from 'jest-mock-extended';
import type { AppConfig } from '../../config/configuration';
import { ConsentsRepository } from './consents.repository';
import { ConsentsService } from './consents.service';

const userId = '6f0c2f4e-8a55-4c1b-9d3e-2b7a1c9e4f10';
const grantedAt = new Date('2026-11-11T12:00:00Z');

describe('ConsentsService', () => {
  const consents = mock<ConsentsRepository>();
  const config = mock<ConfigService<AppConfig, true>>();
  const service = new ConsentsService(consents, config);

  beforeEach(() => {
    jest.resetAllMocks();
    config.get.mockReturnValue({
      functions: {
        'garment-analysis': { recipient: 'openrouter:openai' },
        'outfit-choice': { recipient: 'openrouter:anthropic' },
      },
    });
    consents.findActive.mockResolvedValue([]);
  });

  it('lists every function with the provider that would receive the data', async () => {
    consents.findActive.mockResolvedValue([
      {
        function: 'garment-analysis',
        provider: 'openrouter:openai',
        grantedAt,
      },
    ]);

    await expect(service.list(userId)).resolves.toEqual([
      {
        function: 'garment-analysis',
        provider: 'openrouter:openai',
        granted: true,
        grantedAt,
      },
      {
        function: 'outfit-choice',
        provider: 'openrouter:anthropic',
        granted: false,
        grantedAt: null,
      },
    ]);
  });

  it('does not carry a permission over to a different provider', async () => {
    consents.findActive.mockResolvedValue([
      { function: 'outfit-choice', provider: 'openrouter:google', grantedAt },
    ]);

    await expect(
      service.assertGranted(userId, 'outfit-choice'),
    ).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
  });

  it('does not carry a permission over to another function', async () => {
    consents.findActive.mockResolvedValue([
      {
        function: 'garment-analysis',
        provider: 'openrouter:openai',
        grantedAt,
      },
    ]);

    await expect(
      service.assertGranted(userId, 'garment-analysis'),
    ).resolves.toBeUndefined();
    await expect(
      service.assertGranted(userId, 'outfit-choice'),
    ).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
  });

  it('records the permission for the provider the person was shown', async () => {
    await service.grant(userId, 'garment-analysis', 'openrouter:openai');

    expect(consents.grant).toHaveBeenCalledWith(
      userId,
      'garment-analysis',
      'openrouter:openai',
    );
  });

  it('refuses a permission that names a provider no longer in use', async () => {
    await expect(
      service.grant(userId, 'garment-analysis', 'openrouter:google'),
    ).rejects.toMatchObject({ code: 'CONSENT_PROVIDER_MISMATCH' });
    expect(consents.grant).not.toHaveBeenCalled();
  });

  it('withdraws the permission of one function only', async () => {
    const state = await service.revoke(userId, 'outfit-choice');

    expect(consents.revoke).toHaveBeenCalledWith(userId, 'outfit-choice');
    expect(state).toMatchObject({ function: 'outfit-choice', granted: false });
  });
});

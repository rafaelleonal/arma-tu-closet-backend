import type { ConfigService } from '@nestjs/config';
import { mock } from 'jest-mock-extended';
import type { AppConfig } from '../../config/configuration';
import { SafeLogger } from '../../shared/logging/safe-logger';
import { UsageService } from '../usage/usage.service';
import { StatusRepository } from './status.repository';
import { StatusService } from './status.service';

const now = new Date('2026-11-11T12:00:00Z');
const secondsLater = (seconds: number) =>
  new Date(now.getTime() + seconds * 1000);

describe('StatusService', () => {
  const config = mock<ConfigService<AppConfig, true>>();
  const repository = mock<StatusRepository>();
  const usage = mock<UsageService>();
  const logger = mock<SafeLogger>();
  let service: StatusService;

  const route = {
    simulated: false,
    processors: ['OpenRouter', 'Example Cloud'],
    retentionDays: 30,
  };

  function configure(
    garmentEnabled: boolean,
    outfitEnabled: boolean,
    tryOnEnabled = false,
  ) {
    const values: Record<string, unknown> = {
      appVersion: 'abc123',
      ai: {
        functions: {
          'garment-analysis': { enabled: garmentEnabled },
          'outfit-choice': { enabled: outfitEnabled },
        },
        tryOn: { enabled: tryOnEnabled, route },
      },
    };
    config.get.mockImplementation((key: string) => values[key]);
  }

  beforeEach(() => {
    jest.resetAllMocks();
    service = new StatusService(config, repository, usage, logger);
    usage.hasBudgetFor.mockResolvedValue(true);
  });

  it('reports each function with its own switch', async () => {
    configure(true, false);

    await expect(service.getStatus(now)).resolves.toEqual({
      status: 'ok',
      version: 'abc123',
      features: {
        garmentAnalysis: { enabled: true },
        outfitChoice: { enabled: false },
        tryOn: { enabled: false, route: null },
      },
    });
  });

  it('reports the fitting room on its own, with the route the app must show', async () => {
    configure(false, false, true);

    const { features } = await service.getStatus(now);

    expect(features).toEqual({
      garmentAnalysis: { enabled: false },
      outfitChoice: { enabled: false },
      tryOn: { enabled: true, route },
    });
  });

  it('names no route while the fitting room has no budget left', async () => {
    configure(true, false, true);
    usage.hasBudgetFor.mockImplementation((fn) =>
      Promise.resolve(fn !== 'try-on'),
    );

    const { features } = await service.getStatus(now);

    expect(features.tryOn).toEqual({ enabled: false, route: null });
    expect(features.garmentAnalysis.enabled).toBe(true);
  });

  it('does not look at the budget of a function that is switched off', async () => {
    configure(false, false);

    await service.getStatus(now);

    expect(usage.hasBudgetFor).not.toHaveBeenCalled();
  });

  it('turns a function off when the spend cap leaves no room for it', async () => {
    configure(true, true);
    usage.hasBudgetFor.mockImplementation((fn) =>
      Promise.resolve(fn !== 'outfit-choice'),
    );

    const status = await service.getStatus(now);

    expect(status.features).toMatchObject({
      garmentAnalysis: { enabled: true },
      outfitChoice: { enabled: false },
    });
  });

  it('turns a function off when the spend cannot be read', async () => {
    configure(true, false);
    usage.hasBudgetFor.mockRejectedValue(new Error('ECONNREFUSED'));

    const status = await service.getStatus(now);

    expect(status.features.garmentAnalysis.enabled).toBe(false);
  });

  it('reads the budget again only after its short cache expires', async () => {
    configure(true, false);

    await service.getStatus(now);
    await service.getStatus(secondsLater(10));
    expect(usage.hasBudgetFor).toHaveBeenCalledTimes(1);

    await service.getStatus(secondsLater(16));
    expect(usage.hasBudgetFor).toHaveBeenCalledTimes(2);
  });

  it('is healthy when the database answers', async () => {
    repository.pingDatabase.mockResolvedValue();

    await expect(service.checkHealth()).resolves.toEqual({ database: 'ok' });
  });

  it('is unavailable when the database does not answer', async () => {
    repository.pingDatabase.mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(service.checkHealth()).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
  });
});

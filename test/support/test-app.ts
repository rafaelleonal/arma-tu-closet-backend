import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import {
  GARMENT_ANALYSIS_PROVIDER,
  OUTFIT_CHOICE_PROVIDER,
  TRY_ON_PROVIDER,
  type GarmentAnalysisProvider,
  type OutfitChoiceProvider,
  type TryOnProvider,
} from '../../src/modules/ai/providers/ai-provider';
import {
  TASK_TOKEN_VERIFIER,
  USER_TOKEN_VERIFIER,
} from '../../src/modules/auth/auth.tokens';
import { IDENTITY_ADMIN } from '../../src/modules/users/identity-admin';
import { JwksTokenVerifier } from '../../src/shared/auth/token-verifier';
import {
  createTestIssuer,
  secondsAgo,
} from '../../src/shared/testing/token-factory';
import { createOwnerPool } from './database';
import { TEST_AUTH, TEST_TASKS } from './environment';

export interface TestApp {
  app: NestExpressApplication;
  owner: Pool;
  identityAdmin: { deleteUser: jest.Mock<Promise<void>, [string]> };
  /** Every line the API wrote, captured instead of printed. */
  logLines: string[];
  api(): ReturnType<typeof request>;
  sessionToken(userId: string): Promise<string>;
  schedulerToken(): Promise<string>;
  close(): Promise<void>;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/**
 * The whole API over a real database. Only the edges are replaced: sessions
 * are signed by a throwaway key, and the identity and AI providers are fakes.
 */
export async function createTestApp(providers: {
  garment: GarmentAnalysisProvider;
  outfit: OutfitChoiceProvider;
  /** Left out, the app keeps the simulated fitting room it is configured with. */
  tryOn?: TryOnProvider;
}): Promise<TestApp> {
  const logLines: string[] = [];
  jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    logLines.push(String(chunk));
    return true;
  });
  const sessions = await createTestIssuer('ES256');
  const scheduler = await createTestIssuer('RS256');
  const identityAdmin = {
    deleteUser: jest.fn<Promise<void>, [string]>().mockResolvedValue(),
  };

  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (providers.tryOn)
    builder = builder
      .overrideProvider(TRY_ON_PROVIDER)
      .useValue(providers.tryOn);
  const moduleRef = await builder
    .overrideProvider(USER_TOKEN_VERIFIER)
    .useValue(
      new JwksTokenVerifier(sessions.keySet, {
        ...TEST_AUTH,
        algorithms: ['ES256', 'RS256'],
      }),
    )
    .overrideProvider(TASK_TOKEN_VERIFIER)
    .useValue(
      new JwksTokenVerifier(scheduler.keySet, {
        issuer: 'https://accounts.google.com',
        audience: TEST_TASKS.audience,
        algorithms: ['RS256'],
      }),
    )
    .overrideProvider(IDENTITY_ADMIN)
    .useValue(identityAdmin)
    .overrideProvider(GARMENT_ANALYSIS_PROVIDER)
    .useValue(providers.garment)
    .overrideProvider(OUTFIT_CHOICE_PROVIDER)
    .useValue(providers.outfit)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    bodyParser: false,
    logger: false,
  });
  configureApp(app);
  // One listening server, so simultaneous requests share it like in production.
  await app.listen(0, '127.0.0.1');
  const owner = createOwnerPool();

  return {
    app,
    owner,
    identityAdmin,
    logLines,
    api: () => request(app.getHttpServer()),
    sessionToken: (userId) =>
      sessions.sign({
        iss: TEST_AUTH.issuer,
        aud: TEST_AUTH.audience,
        sub: userId,
        amr: [{ method: 'oauth', timestamp: secondsAgo(30) }],
      }),
    schedulerToken: () =>
      scheduler.sign({
        iss: 'https://accounts.google.com',
        aud: TEST_TASKS.audience,
        sub: '1234567890',
        email: TEST_TASKS.serviceAccountEmail,
        email_verified: true,
      }),
    close: async () => {
      await app.close();
      await owner.end();
      jest.restoreAllMocks();
    },
  };
}

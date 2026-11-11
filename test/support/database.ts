import type { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import type { AppConfig } from '../../src/config/configuration';
import { PrismaService } from '../../src/shared/database/prisma.service';
import { TEST_DATABASE_URL, TEST_DIRECT_URL } from './environment';

/** The same limited role the API uses in production. Never mocked. */
export function createRuntimePrisma(): PrismaService {
  const config = {
    get: () => TEST_DATABASE_URL,
  } as unknown as ConfigService<AppConfig, true>;
  return new PrismaService(config);
}

/** Owner connection, for arranging and inspecting rows the API cannot touch. */
export function createOwnerPool(): Pool {
  return new Pool({ connectionString: TEST_DIRECT_URL, max: 2 });
}

export async function resetDatabase(owner: Pool): Promise<void> {
  await owner.query('TRUNCATE TABLE users, ai_spend CASCADE');
}

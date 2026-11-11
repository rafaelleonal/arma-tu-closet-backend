import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { createOwnerPool } from '../support/database';

const migrationsDirectory = join(__dirname, '..', '..', 'prisma', 'migrations');
const migrationNames = readdirSync(migrationsDirectory, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

describe('migrations on a real database', () => {
  let owner: Pool;

  beforeAll(() => {
    owner = createOwnerPool();
  });
  afterAll(() => owner.end());

  it.each(migrationNames)(
    'runs %s again on the migrated schema without failing',
    async (name) => {
      const sql = readFileSync(
        join(migrationsDirectory, name, 'migration.sql'),
        'utf8',
      );

      await expect(owner.query(sql)).resolves.toBeDefined();
    },
  );

  it('keeps row level security on for every application table', async () => {
    const { rows } = await owner.query<{ relname: string }>(
      `SELECT relname FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
         AND relname <> '_prisma_migrations' AND NOT relrowsecurity`,
    );

    expect(rows).toEqual([]);
  });

  it('grants the runtime role no DELETE on any table', async () => {
    const { rows } = await owner.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.role_table_grants
       WHERE grantee = 'outfit_app' AND privilege_type IN ('DELETE', 'TRUNCATE')`,
    );

    expect(rows).toEqual([]);
  });
});

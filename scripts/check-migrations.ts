import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { validateMigrationSql } from '../src/shared/database/migration-checker';

const migrationsDirectory = join(__dirname, '..', 'prisma', 'migrations');

const failures = readdirSync(migrationsDirectory, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => join(migrationsDirectory, entry.name, 'migration.sql'))
  .filter((file) => existsSync(file))
  .map((file) => ({
    file,
    problems: validateMigrationSql(readFileSync(file, 'utf8')),
  }))
  .filter(({ problems }) => problems.length > 0);

for (const { file, problems } of failures) {
  console.error(file);
  for (const problem of problems) console.error(`  - ${problem}`);
}
if (failures.length > 0) process.exitCode = 1;
else console.log('Migrations follow the idempotency and privilege rules.');

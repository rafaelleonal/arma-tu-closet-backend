import { validateMigrationSql } from './migration-checker';

const validTable = `
  CREATE TABLE IF NOT EXISTS "ai_consents" ("id" UUID NOT NULL);
  ALTER TABLE "ai_consents" ENABLE ROW LEVEL SECURITY;
  GRANT SELECT, INSERT, UPDATE ON TABLE "ai_consents" TO outfit_app;
`;

describe('validateMigrationSql', () => {
  it('accepts a re-runnable table with RLS and explicit grants', () => {
    expect(validateMigrationSql(validTable)).toEqual([]);
  });

  it.each([
    ['CREATE TABLE "t" ("id" UUID);', 'CREATE TABLE needs IF NOT EXISTS'],
    ['CREATE INDEX "i" ON "t" ("id");', 'CREATE INDEX needs IF NOT EXISTS'],
    [
      'CREATE UNIQUE INDEX "i" ON "t" ("id");',
      'CREATE INDEX needs IF NOT EXISTS',
    ],
    ['ALTER TABLE "t" ADD COLUMN "c" TEXT;', 'ADD COLUMN needs IF NOT EXISTS'],
    [
      'CREATE FUNCTION f() RETURNS INT LANGUAGE sql AS $$ SELECT 1 $$;',
      'CREATE FUNCTION needs OR REPLACE',
    ],
    ['DROP INDEX "i";', 'DROP needs IF EXISTS'],
  ])('rejects %s', (sql, problem) => {
    expect(validateMigrationSql(sql)).toContain(problem);
  });

  it('rejects a new table that leaves RLS off', () => {
    const sql = validTable.replace(/ALTER TABLE[^;]+;/, '');

    expect(validateMigrationSql(sql)).toContain(
      'table ai_consents must enable row level security',
    );
  });

  it('rejects a new table without a grant to the runtime role', () => {
    const sql = validTable.replace(/GRANT[^;]+;/, '');

    expect(validateMigrationSql(sql)).toContain(
      'table ai_consents needs an explicit GRANT to outfit_app',
    );
  });

  it.each(['SELECT, DELETE', 'ALL'])(
    'rejects granting %s to the runtime role',
    (privileges) => {
      const sql = validTable.replace('SELECT, INSERT, UPDATE', privileges);

      expect(validateMigrationSql(sql)).toContain(
        'table ai_consents must not grant DELETE to outfit_app',
      );
    },
  );

  it('rejects a policy that fails on the second run', () => {
    const sql = 'CREATE POLICY "p" ON "t" FOR ALL TO outfit_app USING (true);';

    expect(validateMigrationSql(sql)).toContain(
      'policy p needs DROP POLICY IF EXISTS first',
    );
  });

  it.each([
    'ALTER TABLE "t" DROP COLUMN IF EXISTS "c";',
    'DROP TABLE IF EXISTS "t";',
    'ALTER TABLE "t" RENAME COLUMN "a" TO "b";',
    'ALTER TABLE "t" ALTER COLUMN "a" TYPE TEXT;',
  ])('rejects %s unless the break is acknowledged', (sql) => {
    expect(validateMigrationSql(sql)).toHaveLength(1);
    expect(
      validateMigrationSql(
        `-- migration-checker: allow-destructive: column unused since 0.3\n${sql}`,
      ),
    ).toEqual([]);
  });

  it('ignores statements that are commented out', () => {
    expect(validateMigrationSql('-- CREATE TABLE "t" ("id" UUID);')).toEqual(
      [],
    );
  });
});

/**
 * Static rules for migration files. `prisma migrate deploy` runs each file
 * without a transaction, and the previous release keeps serving while the new
 * schema is live, so a migration must be re-runnable and backward-compatible.
 */
export const RUNTIME_ROLE = 'outfit_app';
export const ALLOW_DESTRUCTIVE = 'migration-checker: allow-destructive';

const RULES: { pattern: RegExp; problem: string }[] = [
  {
    pattern: /\bCREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS)/i,
    problem: 'CREATE TABLE needs IF NOT EXISTS',
  },
  {
    pattern:
      /\bCREATE\s+(UNIQUE\s+)?INDEX\s+(CONCURRENTLY\s+)?(?!IF\s+NOT\s+EXISTS)/i,
    problem: 'CREATE INDEX needs IF NOT EXISTS',
  },
  {
    pattern: /\bADD\s+COLUMN\s+(?!IF\s+NOT\s+EXISTS)/i,
    problem: 'ADD COLUMN needs IF NOT EXISTS',
  },
  {
    pattern: /\bCREATE\s+FUNCTION\b/i,
    problem: 'CREATE FUNCTION needs OR REPLACE',
  },
  {
    pattern:
      /\bDROP\s+(TABLE|INDEX|POLICY|FUNCTION|CONSTRAINT)\s+(?!IF\s+EXISTS)/i,
    problem: 'DROP needs IF EXISTS',
  },
];

const DESTRUCTIVE =
  /\b(DROP\s+TABLE|DROP\s+COLUMN|RENAME\s+(TO|COLUMN)|ALTER\s+COLUMN\s+\S+\s+(SET\s+DATA\s+)?TYPE)\b/i;
const CREATED_TABLE = /\bCREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+"?(\w+)"?/gi;
const CREATED_POLICY = /\bCREATE\s+POLICY\s+"?(\w+)"?\s+ON\s+"?(\w+)"?/gi;

function stripComments(sql: string): string {
  return sql.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

function statementsOf(sql: string): string[] {
  return sql
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean);
}

function tableProblems(sql: string, table: string): string[] {
  const name = `"?${table}"?`;
  const problems: string[] = [];
  const enablesRls = new RegExp(
    `ALTER\\s+TABLE\\s+${name}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`,
    'i',
  );
  const grantsRuntime = new RegExp(
    `GRANT\\s+[\\w\\s,]+\\s+ON\\s+TABLE\\s+${name}\\s+TO\\s+${RUNTIME_ROLE}\\b`,
    'i',
  );
  const grantsDelete = new RegExp(
    `GRANT\\s+[\\w\\s,]*\\b(DELETE|ALL)\\b[\\w\\s,]*\\s+ON\\s+TABLE\\s+${name}\\s+TO\\s+${RUNTIME_ROLE}\\b`,
    'i',
  );
  if (!enablesRls.test(sql))
    problems.push(`table ${table} must enable row level security`);
  if (!grantsRuntime.test(sql))
    problems.push(`table ${table} needs an explicit GRANT to ${RUNTIME_ROLE}`);
  if (grantsDelete.test(sql))
    problems.push(`table ${table} must not grant DELETE to ${RUNTIME_ROLE}`);
  return problems;
}

export function validateMigrationSql(rawSql: string): string[] {
  const sql = stripComments(rawSql);
  const problems = new Set<string>();

  for (const statement of statementsOf(sql)) {
    for (const rule of RULES)
      if (rule.pattern.test(statement)) problems.add(rule.problem);
  }

  if (DESTRUCTIVE.test(sql) && !rawSql.includes(ALLOW_DESTRUCTIVE))
    problems.add(
      `destructive change needs a "-- ${ALLOW_DESTRUCTIVE}: <reason>" comment`,
    );

  for (const [, table] of sql.matchAll(CREATED_TABLE))
    tableProblems(sql, table).forEach((problem) => problems.add(problem));

  for (const [, policy, table] of sql.matchAll(CREATED_POLICY)) {
    const dropsFirst = new RegExp(
      `DROP\\s+POLICY\\s+IF\\s+EXISTS\\s+"?${policy}"?\\s+ON\\s+"?${table}"?`,
      'i',
    );
    if (!dropsFirst.test(sql))
      problems.add(`policy ${policy} needs DROP POLICY IF EXISTS first`);
  }

  return [...problems];
}

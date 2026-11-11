import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { TEST_DIRECT_URL } from './environment';

/** Applies the real migrations, as the owner role, before any suite runs. */
export default function globalSetup(): void {
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: join(__dirname, '..', '..'),
    env: { ...process.env, DIRECT_URL: TEST_DIRECT_URL },
    stdio: 'pipe',
  });
}

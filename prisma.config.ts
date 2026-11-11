import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Migrations use the owner role through DIRECT_URL. The API never does.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env['DIRECT_URL'] },
});

import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppModule } from '../src/app.module';
import { buildOpenApiDocument, configureApp } from '../src/app.setup';

// The document comes from decorators: no database or provider is contacted.
// Configuration is read when the app is created, after these defaults.
process.env.DATABASE_URL ??=
  'postgresql://outfit_app:outfit_app@127.0.0.1:55432/outfit_dev';
process.env.SUPABASE_URL ??= 'http://127.0.0.1:54321';

const outputPath = join(__dirname, '..', 'openapi.json');

async function main(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: false,
    bodyParser: false,
  });
  configureApp(app);
  const document = `${JSON.stringify(buildOpenApiDocument(app), null, 2)}\n`;
  await app.close();

  if (!process.argv.includes('--check')) {
    writeFileSync(outputPath, document);
    console.log('openapi.json written.');
    return;
  }
  if (readFileSync(outputPath, 'utf8') !== document) {
    console.error('openapi.json is out of date. Run `pnpm openapi`.');
    process.exitCode = 1;
  }
}

void main();

import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import type { AppConfig } from './config/configuration';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // Request and error lines come from SafeLogger, with a closed field list.
    logger: ['error', 'warn'],
    bodyParser: false,
  });
  configureApp(app);
  app.enableShutdownHooks();
  const port = app.get(ConfigService<AppConfig, true>).get('port', {
    infer: true,
  });
  await app.listen(port, '0.0.0.0');
}

void bootstrap();

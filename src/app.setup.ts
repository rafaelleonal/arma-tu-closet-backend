import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
} from '@nestjs/swagger';
import { json } from 'express';
import helmet from 'helmet';
import type { AppConfig } from './config/configuration';
import { GARMENT_ANALYSIS_BODY_BYTES } from './modules/ai/contracts/garment-analysis.contract';
import { TRY_ON_BODY_BYTES } from './modules/ai/contracts/try-on.contract';
import { requestLogMiddleware } from './shared/logging/request-log.middleware';
import { SafeLogger } from './shared/logging/safe-logger';

export const API_PREFIX = 'api';
const MAX_JSON_BODY_SIZE = '100kb';
/** A compressed body could expand past any limit, so none is accepted. */
const NO_COMPRESSION = { inflate: false };

/** Shared by the server and the e2e tests, so both run the same pipeline. */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get(ConfigService<AppConfig, true>);
  app.use(requestLogMiddleware(app.get(SafeLogger)));
  app.use(helmet());
  // Only the photo routes accept a large body: client-reduced images.
  app.use(
    `/${API_PREFIX}/garment-analysis`,
    json({ limit: GARMENT_ANALYSIS_BODY_BYTES, ...NO_COMPRESSION }),
  );
  app.use(
    `/${API_PREFIX}/try-ons`,
    json({ limit: TRY_ON_BODY_BYTES, ...NO_COMPRESSION }),
  );
  app.use(json({ limit: MAX_JSON_BODY_SIZE, ...NO_COMPRESSION }));
  app.enableCors({
    origin: config.get('corsOrigins', { infer: true }),
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Idempotency-Key',
      'X-App-Version',
    ],
  });
  app.setGlobalPrefix(API_PREFIX);
}

export function buildOpenApiDocument(
  app: NestExpressApplication,
): OpenAPIObject {
  const documentConfig = new DocumentBuilder()
    .setTitle('Arma tu outfit API')
    .setDescription(
      'Optional accounts and cloud functions. The closet stays on the phone.',
    )
    .setVersion('0.3.0')
    .addBearerAuth()
    .build();
  return SwaggerModule.createDocument(app, documentConfig);
}

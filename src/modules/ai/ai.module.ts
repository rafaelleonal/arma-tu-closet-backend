import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration';
import { ConsentsModule } from '../consents/consents.module';
import { UsageModule } from '../usage/usage.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { ImageSanitizer } from './image-sanitizer';
import {
  GARMENT_ANALYSIS_PROVIDER,
  OUTFIT_CHOICE_PROVIDER,
  TRY_ON_PROVIDER,
} from './providers/ai-provider';
import {
  createGarmentProvider,
  createOutfitProvider,
  createTryOnProvider,
} from './providers/provider-registry';
import { TryOnController } from './try-on.controller';
import { TryOnService } from './try-on.service';

/**
 * The two endpoints of the local proxy, now behind a session, a permission,
 * quotas and a spend cap, plus the fitting room. The AI only proposes; it
 * never saves a garment. A photo of a person reaches this API through the
 * fitting room alone (ADR-014), and nowhere is it stored.
 */
@Module({
  imports: [ConsentsModule, UsageModule],
  controllers: [AiController, TryOnController],
  providers: [
    AiService,
    TryOnService,
    ImageSanitizer,
    {
      provide: TRY_ON_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) =>
        createTryOnProvider(config.get('ai', { infer: true })),
    },
    {
      provide: GARMENT_ANALYSIS_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) =>
        createGarmentProvider(config.get('ai', { infer: true })),
    },
    {
      provide: OUTFIT_CHOICE_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) =>
        createOutfitProvider(config.get('ai', { infer: true })),
    },
  ],
})
export class AiModule {}

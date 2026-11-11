import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration';
import { ConsentsModule } from '../consents/consents.module';
import { UsageModule } from '../usage/usage.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import {
  GARMENT_ANALYSIS_PROVIDER,
  OUTFIT_CHOICE_PROVIDER,
} from './providers/ai-provider';
import {
  createGarmentProvider,
  createOutfitProvider,
} from './providers/provider-registry';

/**
 * The two endpoints of the local proxy, now behind a session, a permission,
 * quotas and a spend cap. The AI only proposes; it never saves a garment, and
 * a photo of a person never reaches this API.
 */
@Module({
  imports: [ConsentsModule, UsageModule],
  controllers: [AiController],
  providers: [
    AiService,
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

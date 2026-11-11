import { Global, Module } from '@nestjs/common';
import { SafeLogger } from './safe-logger';

@Global()
@Module({ providers: [SafeLogger], exports: [SafeLogger] })
export class LoggingModule {}

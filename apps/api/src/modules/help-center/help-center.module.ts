import { Module } from '@nestjs/common';
import { HelpCenterController } from './help-center.controller';

/**
 * Help Center — a public, read-only documentation API backed by a static
 * TypeScript seed (apps/api/src/modules/help-center/help-articles.seed.ts).
 *
 * Kept as a pure controller-only module: no service, no DB. Adding a new
 * article = editing the seed file, restarting the API process.
 */
@Module({
  controllers: [HelpCenterController],
})
export class HelpCenterModule {}

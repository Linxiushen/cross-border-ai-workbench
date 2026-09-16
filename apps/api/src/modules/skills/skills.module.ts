import { Module } from '@nestjs/common';
import { SkillsController } from './skills.controller';
import { SkillsService } from './skills.service';
import { BillingModule } from '../billing/billing.module';

/**
 * SkillsModule —— Skills 库。MCPRegistry 走 @Global MCPModule 自动可注入；BillingModule 提供计费。
 */
@Module({
  imports: [BillingModule],
  controllers: [SkillsController],
  providers: [SkillsService],
  exports: [SkillsService],
})
export class SkillsModule {}

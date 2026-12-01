import { Module } from '@nestjs/common';
import { SkillsController } from './skills.controller';
import { SkillsService } from './skills.service';
import { AgentModule } from '../agent/agent.module';

/**
 * Skills share AgentModule's selected gateway, persistence and bounded runtime.
 */
@Module({
  imports: [AgentModule],
  controllers: [SkillsController],
  providers: [SkillsService],
  exports: [SkillsService],
})
export class SkillsModule {}

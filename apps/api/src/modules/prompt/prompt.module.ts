import { Global, Module } from '@nestjs/common';
import { PromptService } from './prompt.service';
import { PromptAdminController } from './prompt.controller';
import { AdminGuard } from '../admin/admin.guard';

@Global()
@Module({
  controllers: [PromptAdminController],
  providers: [PromptService, AdminGuard],
  exports: [PromptService],
})
export class PromptModule {}

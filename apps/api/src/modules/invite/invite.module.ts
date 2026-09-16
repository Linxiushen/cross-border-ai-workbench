import { Global, Module } from '@nestjs/common';
import { InviteController } from './invite.controller';
import { InviteService } from './invite.service';
import { AdminGuard } from '../admin/admin.guard';

@Global()
@Module({
  controllers: [InviteController],
  providers: [InviteService, AdminGuard],
  exports: [InviteService],
})
export class InviteModule {}

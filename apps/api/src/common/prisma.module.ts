import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { ReplicaPrismaService } from './replica-prisma.service';

@Global()
@Module({
  providers: [PrismaService, ReplicaPrismaService],
  exports: [PrismaService, ReplicaPrismaService],
})
export class PrismaModule {}

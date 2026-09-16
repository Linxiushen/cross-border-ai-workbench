import { Module } from '@nestjs/common';
import { DsarController } from './dsar.controller';
import { DsarSelfServeController } from './self-serve.controller';
import { DsarService } from './dsar.service';

@Module({
  // SelfServe 在前：暴露 /dsar/self/* 路径，与 admin DsarController 的 /dsar 根路径不冲突
  controllers: [DsarSelfServeController, DsarController],
  providers: [DsarService],
})
export class DsarModule {}

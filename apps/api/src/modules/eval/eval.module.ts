import { Module } from '@nestjs/common';
import { EvalController } from './eval.controller';
import { EvalService } from './eval.service';
import { AgentModule } from '../agent/agent.module';
import { ModelGatewayModule } from '../model-gateway/model-gateway.module';

@Module({
  imports: [AgentModule, ModelGatewayModule],
  controllers: [EvalController],
  providers: [EvalService],
  exports: [EvalService],
})
export class EvalModule {}

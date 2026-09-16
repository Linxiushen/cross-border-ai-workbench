import { Module } from '@nestjs/common';
import { BenchmarkController } from './benchmark.controller';
import { BenchmarkService } from './benchmark.service';
import { ArenaController } from './arena.controller';
import { ArenaService } from './arena.service';
import { AgentModule } from '../agent/agent.module';

@Module({
  imports: [AgentModule],
  controllers: [BenchmarkController, ArenaController],
  providers: [BenchmarkService, ArenaService],
})
export class BenchmarkModule {}

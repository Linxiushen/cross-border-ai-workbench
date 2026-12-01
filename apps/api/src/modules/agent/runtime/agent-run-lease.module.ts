import { Module } from '@nestjs/common';
import { AgentRunLeaseService } from './agent-run-lease.service';

/** Shared by interactive Agent turns and standalone MCP Agent invocations. */
@Module({ providers: [AgentRunLeaseService], exports: [AgentRunLeaseService] })
export class AgentRunLeaseModule {}

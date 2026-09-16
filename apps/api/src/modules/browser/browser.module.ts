import { Global, Module } from '@nestjs/common';
import { BrowserSessionService } from './browser-session.service';

/**
 * 浏览器自动化模块 —— 暴露 BrowserSessionService 给 MCP 浏览器工具用。
 * @Global 让任何模块都能注入(与 Prisma/Storage 同打法),MCP 工具直接拿。
 */
@Global()
@Module({
  providers: [BrowserSessionService],
  exports: [BrowserSessionService],
})
export class BrowserModule {}

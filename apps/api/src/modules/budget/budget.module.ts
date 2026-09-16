import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PrismaModule } from '../../common/prisma.module';
import { BudgetController } from './budget.controller';
import { BudgetService } from './budget.service';
import { BudgetScheduler } from './budget.scheduler';

/**
 * 预算与告警 —— 每个 tenant 可以配置月度 USD 预算 + 多档百分比告警阈值。
 *
 * 核心能力：
 *   1. CRUD 预算（monthlyLimitUsd / alertThresholds / notifyEmails / enabled）
 *   2. 实时计算 MTD（month-to-date）成本（聚合 AgentRunTrace.totalCostUsd）
 *   3. 月末预测：拿当月已发生的 cost-by-day 数据点做线性回归，
 *      推断剩余日子按"已发生斜率 + 当前均值"两种方法的合成预测值
 *      + 给一个 ±1σ 信心带（基于残差标准差）
 *   4. Scheduler 每小时跑一次，对所有启用的预算逐档比对，越过新阈值就发通知
 *      并把 BudgetAlertFired 写一行，保证同一档同一月内只发一次。
 */
@Module({
  imports: [
    PrismaModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'dev-secret-change-me',
    }),
  ],
  controllers: [BudgetController],
  providers: [BudgetService, BudgetScheduler],
  exports: [BudgetService],
})
export class BudgetModule {}

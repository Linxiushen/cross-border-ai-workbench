import {
  IsString, IsNotEmpty, IsIn, IsNumber, IsObject, IsOptional, Min, Max, IsInt,
} from 'class-validator';

export type PpcObjective = 'acos' | 'tos' | 'sales';

export class GuardrailsDto {
  /** 单次出价变动最大百分比（如 0.2 = ±20%） */
  @IsOptional() @IsNumber() @Min(0) @Max(1)
  maxBidChangePct?: number;
  /** 每日最大花费上限（美分） */
  @IsOptional() @IsInt() @Min(0)
  maxDailyBudgetCents?: number;
  /** 高风险动作（pause 关键词 / 大幅降价）是否需要人工审批 */
  @IsOptional()
  requireApprovalForRisky?: boolean;
}

export class CreateGoalDto {
  @IsString() @IsNotEmpty()
  campaignId!: string;

  @IsIn(['acos', 'tos', 'sales'])
  objective!: PpcObjective;

  /** 目标值：acos 用百分比 (如 25)，tos 用排名位 (如 3)，sales 用美元 */
  @IsNumber() @Min(0)
  target!: number;

  @IsOptional() @IsObject()
  guardrails?: GuardrailsDto;
}

export class ListDecisionsQueryDto {
  @IsOptional() @IsString()
  goalId?: string;

  @IsOptional() @IsIn(['pending', 'approved', 'applied', 'rejected'])
  status?: 'pending' | 'approved' | 'applied' | 'rejected';

  @IsOptional() @IsInt() @Min(1) @Max(200)
  limit?: number;

  @IsOptional() @IsInt() @Min(0)
  offset?: number;
}

export class HarvestNegativesDto {
  @IsString() @IsNotEmpty()
  campaignId!: string;

  @IsInt() @Min(1) @Max(90)
  lookbackDays!: number;
}

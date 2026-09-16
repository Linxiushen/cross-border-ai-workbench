import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ActionContext, WorkflowNodeType } from '../types';
import { ActionRegistryService } from '../action-registry.service';
import { resolveTemplate } from '../types';
import { ActionLike, CatalogSource } from './tool-catalog';

/**
 * ToolDispatcherService —— agent 调用工具的统一入口,同时充当工具目录数据源。
 *
 * 为什么要单独一层(而不是 agent 直接拿 ActionRegistry):
 *   ActionRegistry 的构造函数里**列了每一个 action**(包括 agent_loop),
 *   如果 agent_loop 又直接注入 ActionRegistry,就形成构造期循环依赖。
 *   这里用 ModuleRef 在**执行期**懒解析 registry,彻底打断这个环。
 *
 * 职责:
 *   - catalog 用:实现 CatalogSource(get/list),把 registry 的 action 暴露给 tool-catalog。
 *   - 执行用:dispatch(toolName, input, ctx) —— 先对 input 做模板插值(复用 resolveTemplate),
 *     再调对应 action.execute,返回 outputs。未注册 / 执行报错都抛出可读错误,由 agent 观察并自我修正。
 */
@Injectable()
export class ToolDispatcherService implements CatalogSource {
  private readonly logger = new Logger(ToolDispatcherService.name);
  private cached: ActionRegistryService | null = null;

  constructor(private readonly moduleRef: ModuleRef) {}

  private registry(): ActionRegistryService {
    if (!this.cached) {
      this.cached = this.moduleRef.get(ActionRegistryService, { strict: false });
    }
    return this.cached as ActionRegistryService;
  }

  get(type: string): ActionLike | undefined {
    return this.registry().get(type as WorkflowNodeType) as ActionLike | undefined;
  }

  list(): ActionLike[] {
    return this.registry().list() as ActionLike[];
  }

  /**
   * 调用一个工具。
   * @param toolName 工具名(= WorkflowNodeType)
   * @param input    工具输入(可含 {{...}} 模板,会按 ctx 上游解析)
   * @param ctx      action 执行上下文
   */
  async dispatch(
    toolName: string,
    input: Record<string, any>,
    ctx: ActionContext,
  ): Promise<{ outputs: Record<string, any>; summary?: string }> {
    const action = this.registry().get(toolName as WorkflowNodeType);
    if (!action) throw new Error(`未知工具 '${toolName}'`);
    const resolved = resolveTemplate(input ?? {}, ctx);
    const r = await action.execute(resolved, ctx);
    return { outputs: r.outputs, summary: r.summary };
  }
}

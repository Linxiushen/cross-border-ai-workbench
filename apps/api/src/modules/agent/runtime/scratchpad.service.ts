import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma.service';

interface ScratchpadEntry {
  ts: number;
  note: string;
  tags?: string[];
}

const MAX_ENTRIES_PER_CONV = 50;
const MAX_NOTE_LENGTH = 500;
const TTL_MS = 4 * 60 * 60_000; // 4h —— 远超平均对话长度，但避免内存无限增长
const DEBOUNCE_MS = 5_000;       // 写后 5s 没新变动则 flush 到 DB

/**
 * Scratchpad —— per-conversation 临时记事本（区别于 user_memory 跨对话长期记忆）。
 *
 * 设计:
 *   - 仅在当前对话内可见，对话结束自然丢弃
 *   - 纯内存（不入库）—— 这是"工作记忆"，不是长期持久化对象
 *   - Runtime 每个 turn 把 scratchpad 内容 injec 进 system prompt
 *   - Claude 可以通过 scratchpad_write 工具主动写笔记（"试过 X，失败了，下次别试"）
 *
 * 解决的真实问题:
 *   - agent 在同一 turn 内重复调用失败工具（"keyword_mining 报错了，让我再试一遍同样的参数..."）
 *   - 复杂任务半途 agent "忘了"前面试过哪些方向，绕回去
 *   - 用户多轮对话里，agent 失忆比较明显
 *
 * 不替代 user_memory：那个存"品牌名/市场偏好"等永久信息；scratchpad 存"本对话临时草稿"。
 */
@Injectable()
export class ScratchpadService implements OnModuleDestroy {
  private readonly logger = new Logger(ScratchpadService.name);
  private store = new Map<string, ScratchpadEntry[]>();
  private lastAccess = new Map<string, number>();
  // 哪些对话有未 flush 的脏数据；timer 到时把 store[k] 写库
  private flushTimers = new Map<string, NodeJS.Timeout>();
  private hydrated = new Set<string>(); // 已经从 DB 拉过的 conversationId

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async onModuleDestroy() {
    // 进程退出前把所有 pending 写入刷掉
    for (const [convId, timer] of this.flushTimers) {
      clearTimeout(timer);
      await this.flush(convId).catch(() => {});
    }
    this.flushTimers.clear();
  }

  /**
   * 首次访问一个对话 → 从 DB 拉它的 workingMemory 字段填进内存。
   * 已 hydrate 过就 noop。失败 fail-open（DB 不可用就当作没记忆）。
   */
  private async hydrate(conversationId: string): Promise<void> {
    if (this.hydrated.has(conversationId) || !this.prisma) {
      this.hydrated.add(conversationId);
      return;
    }
    this.hydrated.add(conversationId);
    try {
      const row = await this.prisma.conversation.findUnique({
        where: { id: conversationId },
        select: { workingMemory: true },
      });
      if (row?.workingMemory && Array.isArray(row.workingMemory)) {
        // 防御性 filter: DB 数据可能被人手 mess，跳过无效行
        const sane = (row.workingMemory as any[]).filter(
          (e) => e && typeof e.note === 'string' && typeof e.ts === 'number',
        );
        if (sane.length > 0) {
          this.store.set(conversationId, sane.slice(-MAX_ENTRIES_PER_CONV));
        }
      }
    } catch (e: any) {
      this.logger.warn(`hydrate ${conversationId} failed: ${e.message}`);
    }
  }

  /** Claude 写笔记 */
  async write(conversationId: string, note: string, tags?: string[]): Promise<{ entries: number }> {
    if (!conversationId) return { entries: 0 };
    await this.hydrate(conversationId);
    const list = this.store.get(conversationId) ?? [];
    list.push({
      ts: Date.now(),
      note: note.slice(0, MAX_NOTE_LENGTH),
      tags: tags?.slice(0, 5),
    });
    // FIFO 限制条数 —— 防 agent 一直 scratchpad 写到爆
    while (list.length > MAX_ENTRIES_PER_CONV) list.shift();
    this.store.set(conversationId, list);
    this.lastAccess.set(conversationId, Date.now());
    this.scheduleFlush(conversationId);
    this.gc();
    return { entries: list.length };
  }

  /** Claude 读笔记（runtime 在每 turn 自动 inject 系统 prompt，但 read 工具也可供查询） */
  async read(conversationId: string, tag?: string): Promise<ScratchpadEntry[]> {
    await this.hydrate(conversationId);
    this.lastAccess.set(conversationId, Date.now());
    const list = this.store.get(conversationId) ?? [];
    if (!tag) return list;
    return list.filter((e) => e.tags?.includes(tag));
  }

  /** 同步版本 —— 主循环 inject system prompt 时用（不能 await 太久） */
  readSync(conversationId: string): ScratchpadEntry[] {
    this.lastAccess.set(conversationId, Date.now());
    return this.store.get(conversationId) ?? [];
  }

  /** Debounce: 5s 内多次 write 只 flush 一次 */
  private scheduleFlush(conversationId: string) {
    if (!this.prisma) return;
    const existing = this.flushTimers.get(conversationId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.flushTimers.delete(conversationId);
      this.flush(conversationId).catch((e) => this.logger.warn(`flush failed: ${e.message}`));
    }, DEBOUNCE_MS);
    this.flushTimers.set(conversationId, timer);
  }

  private async flush(conversationId: string): Promise<void> {
    if (!this.prisma) return;
    const list = this.store.get(conversationId) ?? [];
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { workingMemory: list as any },
    }).catch((e) => {
      // 对话已被删 / 无权限 —— 不抛
      this.logger.debug(`flush noop for ${conversationId}: ${e.message}`);
    });
  }

  /** 渲染成 system prompt 注入片段。空内容返回空字符串。同步 —— 必要时调用者先 hydrate。 */
  renderForSystemPrompt(conversationId: string): string {
    const list = this.readSync(conversationId);
    if (list.length === 0) return '';
    const recent = list.slice(-20); // 只 inject 最近 20 条，更早的本对话已 forgot
    const lines = recent.map((e) => {
      const tagStr = e.tags?.length ? ` [${e.tags.join(',')}]` : '';
      return `  - ${e.note}${tagStr}`;
    });
    return (
      '\n\n[Working memory — your own notes in this conversation, persist across turns within the convo]\n' +
      lines.join('\n')
    );
  }

  /** 主循环开始前调一次，确保 system prompt 渲染时是最新的 */
  async ensureHydrated(conversationId: string): Promise<void> {
    return this.hydrate(conversationId);
  }

  async clear(conversationId: string): Promise<{ cleared: number }> {
    const list = this.store.get(conversationId);
    const n = list?.length ?? 0;
    this.store.delete(conversationId);
    this.lastAccess.delete(conversationId);
    const timer = this.flushTimers.get(conversationId);
    if (timer) { clearTimeout(timer); this.flushTimers.delete(conversationId); }
    if (this.prisma) {
      await this.prisma.conversation.update({
        where: { id: conversationId },
        data: { workingMemory: [] as any },
      }).catch(() => {});
    }
    return { cleared: n };
  }

  /** 简单 GC: 4h 未访问的对话扔掉，防止内存泄漏 */
  private gc() {
    if (this.store.size < 100) return; // 阈值前不做
    const cutoff = Date.now() - TTL_MS;
    for (const [k, t] of this.lastAccess) {
      if (t < cutoff) {
        this.store.delete(k);
        this.lastAccess.delete(k);
      }
    }
  }

  /** ops 健康指标 */
  stats() {
    return {
      activeConversations: this.store.size,
      totalEntries: Array.from(this.store.values()).reduce((s, l) => s + l.length, 0),
    };
  }
}

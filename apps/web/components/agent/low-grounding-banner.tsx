'use client';

/**
 * LowGroundingBanner — 当 runtime 的 grounding judge 判定 assistant 回复
 * 引用了未在 tool_result 中出现的数字 / ASIN 时显示的警告条。
 *
 * 视觉规范：claude-orange/cream/ink tokens（与 web app 主题一致）。
 *   - 默认：claude-orange/10 背景 + claude-700 文字 + 左侧橙色提示条
 *   - retried=true：附加一条小字说明 runtime 已自动重试过一轮
 *
 * UX 选择：
 *   - 横幅而非 modal —— 不打断用户阅读，但醒目到无法忽略
 *   - 可关闭（onDismiss）—— 用户确认看到了就行，不要持续打扰
 *   - 折叠"未匹配 token"列表 —— 默认不展开，避免炫技感；高级用户可点开看 raw evidence
 */

import { useState } from 'react';

export interface LowGroundingInfo {
  /** 关联到哪条 assistant 消息（messageId 来自 agent runtime SSE） */
  messageId: string;
  /** 0..1，越低越不可信 */
  score: number;
  /** 没在 tool_result 里找到的可疑 token（最多 ~8 个） */
  unsupported: string[];
  /** runtime 是否已经自动重试过一次（true 时本条 banner 是 second-pass 后仍未达标） */
  retried: boolean;
}

interface LowGroundingBannerProps {
  info: LowGroundingInfo;
  onDismiss?: () => void;
}

export function LowGroundingBanner({ info, onDismiss }: LowGroundingBannerProps) {
  const [expanded, setExpanded] = useState(false);
  const pct = Math.round(info.score * 100);

  return (
    <div
      role="alert"
      className="my-3 border border-claude-300 bg-claude-50 rounded-xl overflow-hidden text-sm"
    >
      <div className="flex items-start gap-3 px-4 py-3">
        {/* 左侧竖条：品牌橙作为警告强调 */}
        <div className="w-1 self-stretch bg-claude-orange rounded-full shrink-0" aria-hidden />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-claude-orange text-base leading-none" aria-hidden>
              ⚠
            </span>
            <span className="font-medium text-ink-900">
              该回复包含未在数据源中找到的数字，请谨慎参考
            </span>
            <span className="ml-auto text-[11px] font-mono text-ink-500">
              grounding {pct}%
            </span>
          </div>

          <p className="text-ink-600 text-[13px] leading-relaxed">
            内部 fact-check 检测到回复中的部分具体数字 / ASIN 未在前面工具调用的返回数据里找到匹配。
            {info.retried ? (
              <>
                <br />
                <span className="text-ink-500 text-[12px]">
                  系统已自动重新生成一次，但仍存在未匹配项 —— 建议人工核对或重新提问。
                </span>
              </>
            ) : null}
          </p>

          {info.unsupported.length > 0 && (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="text-[12px] text-claude-700 hover:text-claude-orange underline-offset-2 hover:underline"
              >
                {expanded
                  ? '收起未匹配项'
                  : `查看 ${info.unsupported.length} 个未匹配的数字 / ASIN →`}
              </button>
              {expanded && (
                <ul className="mt-1.5 flex flex-wrap gap-1.5">
                  {info.unsupported.map((tok) => (
                    <li
                      key={tok}
                      className="font-mono text-[11px] px-2 py-0.5 rounded border border-claude-200 bg-white text-ink-700"
                    >
                      {tok}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="关闭警告"
            className="shrink-0 text-ink-400 hover:text-ink-900 transition-colors -m-1 p-1"
          >
            ✕
          </button>
        )}
      </div>
    </div>
  );
}

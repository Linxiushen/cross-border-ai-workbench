'use client';

/**
 * WhatsNew —— 非侵入式「新功能」公告。侧栏底部一个小按钮，有未读时显示橙色小点；
 * 点开是个轻量弹层，列出最近几次更新（复用 lib/changelog 数据），看过即标记已读。
 * 绝不自动弹出 / 不挡操作，完全不影响用户使用。完整历史在 /changelog。
 */

import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { CHANGELOG, CHANGELOG_KIND_CHIP, CHANGELOG_KIND_LABEL } from '@/lib/changelog';
import { ResponsiveModal, ModalBody } from '@/components/ui/responsive-modal';

const SEEN_KEY = 'neptune.changelog_seen';

export function WhatsNew() {
  const [open, setOpen] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const latest = CHANGELOG[0];

  useEffect(() => {
    try {
      setUnseen(localStorage.getItem(SEEN_KEY) !== (latest?.version ?? ''));
    } catch {
      /* SSR / 隐私模式：不显示小点即可 */
    }
  }, [latest?.version]);

  if (!latest) return null;
  const recent = CHANGELOG.slice(0, 3);

  const openPanel = () => {
    setOpen(true);
    try {
      localStorage.setItem(SEEN_KEY, latest.version);
    } catch {
      /* noop */
    }
    setUnseen(false);
  };

  return (
    <div className="shrink-0 pt-2">
      <button
        onClick={openPanel}
        className="relative flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-sm text-ink-600 hover:bg-cream-200 hover:text-ink-900"
      >
        <Sparkles size={15} className="text-ink-400" aria-hidden="true" />
        <span>新功能</span>
        {unseen && (
          <span className="ml-auto inline-flex items-center gap-1.5">
            <span className="text-[10px] text-claude-orange font-medium">{recent[0].date.slice(5)}</span>
            <span className="w-1.5 h-1.5 rounded-full bg-claude-orange" aria-label="有新内容" />
          </span>
        )}
      </button>

      <ResponsiveModal open={open} onClose={() => setOpen(false)} title="新功能" maxWidthClass="max-w-lg">
        <ModalBody className="space-y-5 max-h-[70vh] overflow-y-auto">
          {recent.map((e) => (
            <div key={e.version}>
              <div className="flex items-baseline gap-2 mb-2">
                <h3 className="font-serif text-base text-ink-900">{e.headline}</h3>
                <span className="text-[11px] text-ink-400 tabular-nums">{e.date}</span>
              </div>
              <ul className="space-y-2">
                {e.items.map((it, i) => (
                  <li key={i} className="flex gap-2 text-sm">
                    <span
                      className={`shrink-0 inline-flex items-center px-1.5 py-0.5 text-[10px] rounded border font-medium ${CHANGELOG_KIND_CHIP[it.kind]}`}
                    >
                      {CHANGELOG_KIND_LABEL[it.kind].zh}
                    </span>
                    <span className="text-ink-700 min-w-0">
                      {it.href ? (
                        <a href={it.href} className="hover:text-claude-orange hover:underline">{it.title}</a>
                      ) : (
                        it.title
                      )}
                      {it.detail && <span className="block text-xs text-ink-400 mt-0.5">{it.detail}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <a href="/changelog" className="block text-center text-xs text-claude-600 hover:underline pt-1">
            查看完整更新日志 →
          </a>
        </ModalBody>
      </ResponsiveModal>
    </div>
  );
}

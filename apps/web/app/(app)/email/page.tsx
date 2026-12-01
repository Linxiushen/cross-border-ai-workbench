'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { emailApi, fmtDateTime, type EmailCampaignRow } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState, EmptyInbox } from '@/components/ui/empty-state';
import { LoadError } from '@/components/ui/load-error';
import {
  canLaunchEmailCampaign,
  emailCampaignStatus,
  shouldPollEmailCampaigns,
} from '@/lib/email-campaign-state';
import { createLatestRequestGuard, isAbortError } from '@/lib/latest-request';
import { createPollLoop } from '@/lib/poll-loop';

type Tab = 'campaigns' | 'contacts' | 'segments' | 'templates';

const EMOJI_PICKER = ['🎉', '✨', '🔥', '💌', '🛒', '⚡', '🎁', '⭐', '👋', '📣', '💡', '🚀'];

const STARTER_TEMPLATES = [
  { key: 'newsletter', name: 'Newsletter', subject: '本月精选 — {{firstName}}, 别错过！', preview: '每月最新动态、精选产品和优惠汇总。', body: '<h1>本月精选</h1><p>Hi {{firstName}},</p><p>这个月我们整理了……</p>' },
  { key: 'promo', name: '促销活动', subject: '🔥 限时 30% off — 仅 48 小时', preview: '突出折扣、CTA 按钮、紧迫感倒计时。', body: '<h1>限时促销</h1><p>所有商品 30% off,仅剩 48 小时!</p>' },
  { key: 'announcement', name: '新品发布', subject: '🚀 隆重发布: 全新系列上线', preview: '产品发布、品牌故事、推荐场景。', body: '<h1>新品发布</h1><p>我们很激动地宣布……</p>' },
  { key: 'transactional', name: '订单确认', subject: '订单 #{{orderId}} 确认', preview: '订单详情、配送跟踪、客服联系方式。', body: '<p>Hi {{firstName}},</p><p>您的订单已确认。</p>' },
];

export default function EmailPage() {
  const [tab, setTab] = useState<Tab>('campaigns');
  return (
    <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-7xl mx-auto">
      <h1 className="text-2xl font-semibold mb-1">邮件营销</h1>
      <p className="text-sm text-ink-600 mb-6">给买家发 newsletter / 促销 / 评价邀请</p>
      <div className="border-b border-ink-200 mb-5 flex gap-1 overflow-x-auto">
        {(['campaigns', 'contacts', 'segments', 'templates'] as Tab[]).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`px-4 py-2.5 text-sm font-medium border-b-2 min-h-[44px] shrink-0 ${tab === t ? 'border-claude-orange text-claude-orange' : 'border-transparent text-ink-600 hover:text-ink-900'}`}>
            {t === 'campaigns' ? '活动' : t === 'contacts' ? '联系人' : t === 'segments' ? '分群' : '模板'}
          </button>
        ))}
      </div>
      {tab === 'campaigns' && <CampaignsTab />}
      {tab === 'contacts' && <ContactsTab />}
      {tab === 'segments' && <SegmentsTab />}
      {tab === 'templates' && <TemplatesTab />}
    </div>
  );
}

function CampaignsTab() {
  const [campaigns, setCampaigns] = useState<EmailCampaignRow[]>([]);
  const [segments, setSegments] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [campaignLoadError, setCampaignLoadError] = useState<string | null>(null);
  const [campaignAction, setCampaignAction] = useState<{ id: string; kind: 'launch' | 'pause' } | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({
    name: '',
    subject: '',
    preheader: '',
    segmentIds: [] as string[],
    templateId: '',
    bodyBlocks: [] as Block[],
  });
  const [previewMode, setPreviewMode] = useState<'mobile' | 'desktop' | 'inbox'>('desktop');
  const [abTest, setAbTest] = useState({ enabled: false, variants: [''] as string[], winnerMetric: 'open' as 'open' | 'click', sampleSize: 20 });
  const [scheduling, setScheduling] = useState(false);
  const [schedule, setSchedule] = useState({ mode: 'now' as 'now' | 'schedule' | 'smart', date: '', time: '', timezone: 'Asia/Shanghai', throttleHours: 0 });
  const campaignLoadGuardRef = useRef(createLatestRequestGuard());
  const campaignActionRef = useRef<string | null>(null);

  const loadCampaigns = useCallback(async () => {
    const guard = campaignLoadGuardRef.current;
    const ticket = guard.begin();
    try {
      const rows = await emailApi.listCampaigns(ticket.signal);
      if (!guard.isCurrent(ticket)) return;
      setCampaigns(rows);
      setCampaignLoadError(null);
    } catch (error) {
      if (guard.isCurrent(ticket) && !isAbortError(error)) {
        setCampaignLoadError(error instanceof Error ? error.message : '活动列表读取失败');
      }
    } finally {
      guard.finish(ticket);
    }
  }, []);

  const load = useCallback(() => {
    void loadCampaigns();
    emailApi.listSegments().then(setSegments).catch(() => {});
    emailApi.listTemplates().then(setTemplates).catch(() => {});
  }, [loadCampaigns]);
  useEffect(() => {
    load();
    return () => campaignLoadGuardRef.current.cancel();
  }, [load]);

  const pollSendingCampaigns = shouldPollEmailCampaigns(campaigns);
  useEffect(() => {
    if (!pollSendingCampaigns) return;
    const loop = createPollLoop(loadCampaigns, 2_000);
    loop.start();
    return () => loop.stop();
  }, [loadCampaigns, pollSendingCampaigns]);

  const recipientCount = useMemo(() => {
    const total = form.segmentIds.reduce((sum, id) => {
      const s = segments.find((x) => x.id === id);
      return sum + (s?.cachedCount ?? 0);
    }, 0);
    // rough dedupe estimate at 8%
    return { gross: total, deduped: Math.round(total * 0.92) };
  }, [form.segmentIds, segments]);

  const complianceIssues = useMemo(() => {
    const html = renderBlocks(form.bodyBlocks).toLowerCase();
    const issues: string[] = [];
    if (!html.includes('{{unsubscribeurl}}') && !html.includes('unsubscribe')) issues.push('缺少退订链接 (建议插入 {{unsubscribeUrl}})');
    if (!html.includes('address') && !html.includes('地址') && !html.includes('街') && !html.includes('road')) issues.push('未发现实体地址 — CAN-SPAM 合规要求');
    if (!form.subject.trim()) issues.push('邮件主题为空');
    if (form.subject.length > 100) issues.push('主题过长 (>100 字符,易触发垃圾邮件过滤)');
    return issues;
  }, [form.bodyBlocks, form.subject]);

  const create = async () => {
    await emailApi.createCampaign({
      name: form.name,
      subject: form.subject,
      preheader: form.preheader,
      segmentId: form.segmentIds[0],
      templateId: form.templateId,
      bodyHtml: renderBlocks(form.bodyBlocks),
      abTest: abTest.enabled ? abTest : null,
      schedule: schedule.mode !== 'now' ? schedule : null,
    });
    setCreating(false);
    setForm({ name: '', subject: '', preheader: '', segmentIds: [], templateId: '', bodyBlocks: [] });
    setAbTest({ enabled: false, variants: [''], winnerMetric: 'open', sampleSize: 20 });
    setSchedule({ mode: 'now', date: '', time: '', timezone: 'Asia/Shanghai', throttleHours: 0 });
    setScheduling(false);
    load();
  };
  const runCampaignAction = async (id: string, kind: 'launch' | 'pause') => {
    if (campaignActionRef.current) return;
    campaignActionRef.current = `${kind}:${id}`;
    setCampaignAction({ id, kind });
    try {
      if (kind === 'launch') {
        const result = await emailApi.launch(id);
        toast.success(`活动已进入发送队列 · ${result.recipients} 位收件人`);
      } else {
        await emailApi.pause(id);
        toast.success('活动已暂停');
      }
      await loadCampaigns();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : kind === 'launch' ? '活动发送失败' : '活动暂停失败');
    } finally {
      campaignActionRef.current = null;
      setCampaignAction(null);
    }
  };
  const launch = async (id: string) => {
    if (complianceIssues.length > 0) {
      if (!(await confirmDialog({ title: '合规警告', body: `检测到 ${complianceIssues.length} 项问题:\n• ${complianceIssues.join('\n• ')}\n\n仍然发送?`, confirmText: '继续发送' }))) return;
    } else {
      if (!(await confirmDialog({ title: '确认发送此活动?', body: '将立即向目标分群投递,无法撤回。', confirmText: '发送' }))) return;
    }
    await runCampaignAction(id, 'launch');
  };
  const pause = async (id: string) => runCampaignAction(id, 'pause');

  const insertEmoji = (e: string) => setForm((f) => ({ ...f, subject: f.subject + e }));
  const addBlock = (type: Block['type']) => setForm((f) => ({ ...f, bodyBlocks: [...f.bodyBlocks, newBlock(type)] }));
  const updateBlock = (i: number, patch: Partial<Block>) => setForm((f) => ({ ...f, bodyBlocks: f.bodyBlocks.map((b, idx) => idx === i ? ({ ...b, ...patch } as Block) : b) }));
  const removeBlock = (i: number) => setForm((f) => ({ ...f, bodyBlocks: f.bodyBlocks.filter((_, idx) => idx !== i) }));
  const moveBlock = (i: number, dir: -1 | 1) => setForm((f) => {
    const arr = [...f.bodyBlocks];
    const j = i + dir;
    if (j < 0 || j >= arr.length) return f;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    return { ...f, bodyBlocks: arr };
  });

  const subjLen = form.subject.length;
  const preLen = form.preheader.length;

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button onClick={() => setCreating(!creating)} className="bg-claude-orange text-white px-4 py-2 rounded-md text-sm">{creating ? '收起' : '+ 新建活动'}</button>
      </div>
      {creating && (
        <div className="border border-ink-200 rounded-lg p-4 space-y-4 bg-white">
          <input placeholder="活动名" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />

          {/* Subject + preheader twin editor with counters */}
          <div className="space-y-2">
            <div>
              <div className="flex justify-between items-center mb-1">
                <label className="text-sm font-medium text-ink-700">邮件主题</label>
                <span className={`text-[11px] ${subjLen > 50 ? 'text-orange-600' : subjLen > 0 ? 'text-ink-500' : 'text-ink-400'}`}>{subjLen}/50 字符 {subjLen > 50 && '(可能被截断)'}</span>
              </div>
              <input placeholder="例: 🔥 新品上线，全场 30% off" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
            </div>
            <div>
              <div className="flex justify-between items-center mb-1">
                <label className="text-sm font-medium text-ink-700">预览文本 (preheader)</label>
                <span className={`text-[11px] ${preLen > 90 ? 'text-orange-600' : preLen > 0 ? 'text-ink-500' : 'text-ink-400'}`}>{preLen}/90 字符</span>
              </div>
              <input placeholder="出现在收件箱主题后的灰色摘要文字" value={form.preheader} onChange={(e) => setForm({ ...form, preheader: e.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
            </div>
            <div className="flex flex-wrap gap-1">
              <span className="text-[11px] text-ink-500 mr-1 self-center">表情:</span>
              {EMOJI_PICKER.map((e) => (
                <button key={e} type="button" onClick={() => insertEmoji(e)} className="w-7 h-7 rounded hover:bg-cream-100 text-sm">{e}</button>
              ))}
            </div>
          </div>

          {/* Audience segment picker */}
          <div>
            <label className="text-sm font-medium text-ink-700 block mb-1">受众分群 (最多 15 个)</label>
            <div className="border border-ink-200 rounded px-2 py-2 flex flex-wrap gap-1 min-h-[40px]">
              {segments.map((s) => {
                const selected = form.segmentIds.includes(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setForm((f) => ({
                      ...f,
                      segmentIds: selected
                        ? f.segmentIds.filter((id) => id !== s.id)
                        : f.segmentIds.length < 15 ? [...f.segmentIds, s.id] : f.segmentIds,
                    }))}
                    className={`text-xs px-2 py-1 rounded-full border ${selected ? 'bg-claude-orange text-white border-claude-orange' : 'bg-white border-ink-200 text-ink-700 hover:border-ink-400'}`}
                  >
                    {s.name} {s.cachedCount != null && <span className="opacity-70">({s.cachedCount})</span>}
                  </button>
                );
              })}
              {segments.length === 0 && <span className="text-xs text-ink-400">暂无分群</span>}
            </div>
            {form.segmentIds.length > 0 && (
              <div className="text-[11px] text-ink-500 mt-1">
                ≈ {recipientCount.gross} 收件人 (去重后 ≈ {recipientCount.deduped})
              </div>
            )}
          </div>

          {/* Simple block builder */}
          <div>
            <label className="text-sm font-medium text-ink-700 block mb-1">邮件正文 (区块拼装)</label>
            <div className="flex gap-1 mb-2 flex-wrap">
              {(['paragraph', 'image', 'button', 'divider'] as Block['type'][]).map((t) => (
                <button key={t} type="button" onClick={() => addBlock(t)} className="text-xs border border-ink-200 hover:bg-cream-50 px-2 py-1 rounded">
                  + {t === 'paragraph' ? '段落' : t === 'image' ? '图片' : t === 'button' ? '按钮' : '分隔线'}
                </button>
              ))}
            </div>
            <div className="space-y-2">
              {form.bodyBlocks.length === 0 && <div className="text-xs text-ink-400 border border-dashed border-ink-200 rounded p-4 text-center">点击上方按钮添加区块</div>}
              {form.bodyBlocks.map((b, i) => (
                <div key={i} className="border border-ink-100 rounded p-2 bg-cream-50">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[11px] text-ink-500 uppercase">{b.type}</span>
                    <div className="flex gap-1">
                      <button onClick={() => moveBlock(i, -1)} className="text-xs text-ink-500 px-1">↑</button>
                      <button onClick={() => moveBlock(i, 1)} className="text-xs text-ink-500 px-1">↓</button>
                      <button onClick={() => removeBlock(i)} className="text-xs text-red-500 px-1">×</button>
                    </div>
                  </div>
                  {b.type === 'paragraph' && (
                    <textarea value={b.text} onChange={(e) => updateBlock(i, { text: e.target.value })} rows={2} className="w-full border border-ink-200 rounded px-2 py-1 text-xs" placeholder="段落文字…" />
                  )}
                  {b.type === 'image' && (
                    <input value={b.url} onChange={(e) => updateBlock(i, { url: e.target.value })} className="w-full border border-ink-200 rounded px-2 py-1 text-xs" placeholder="图片 URL (https://…)" />
                  )}
                  {b.type === 'button' && (
                    <div className="grid grid-cols-2 gap-1">
                      <input value={b.text} onChange={(e) => updateBlock(i, { text: e.target.value })} className="border border-ink-200 rounded px-2 py-1 text-xs" placeholder="按钮文字" />
                      <input value={b.url} onChange={(e) => updateBlock(i, { url: e.target.value })} className="border border-ink-200 rounded px-2 py-1 text-xs" placeholder="链接 URL" />
                    </div>
                  )}
                  {b.type === 'divider' && <div className="border-t border-ink-200 my-1" />}
                </div>
              ))}
            </div>
          </div>

          {/* Live preview tabs */}
          <div>
            <div className="flex gap-1 mb-2">
              {(['mobile', 'desktop', 'inbox'] as const).map((m) => (
                <button key={m} onClick={() => setPreviewMode(m)} className={`text-xs px-3 py-1 rounded ${previewMode === m ? 'bg-ink-900 text-white' : 'border border-ink-200 text-ink-600'}`}>
                  {m === 'mobile' ? '📱 移动' : m === 'desktop' ? '🖥 桌面' : '📥 收件箱'}
                </button>
              ))}
            </div>
            <PreviewPane mode={previewMode} subject={form.subject} preheader={form.preheader} bodyHtml={renderBlocks(form.bodyBlocks)} />
          </div>

          {/* A/B subject-line test */}
          <div className="border border-ink-100 rounded p-3 bg-cream-50">
            <label className="flex items-center gap-2 text-xs font-medium">
              <input type="checkbox" checked={abTest.enabled} onChange={(e) => setAbTest({ ...abTest, enabled: e.target.checked })} />
              A/B 主题行测试
            </label>
            {abTest.enabled && (
              <div className="mt-2 space-y-2">
                {abTest.variants.map((v, i) => (
                  <div key={i} className="flex gap-1">
                    <input value={v} onChange={(e) => { const arr = [...abTest.variants]; arr[i] = e.target.value; setAbTest({ ...abTest, variants: arr }); }} placeholder={`变体 ${String.fromCharCode(65 + i)} 主题`} className="flex-1 border border-ink-200 rounded px-2 py-1 text-xs" />
                    {abTest.variants.length > 1 && <button type="button" onClick={() => setAbTest({ ...abTest, variants: abTest.variants.filter((_, idx) => idx !== i) })} className="text-xs text-red-500 px-2">×</button>}
                  </div>
                ))}
                {abTest.variants.length < 5 && (
                  <button type="button" onClick={() => setAbTest({ ...abTest, variants: [...abTest.variants, ''] })} className="text-xs text-claude-orange">+ 添加变体</button>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-xs flex items-center gap-1">
                    胜出指标:
                    <select value={abTest.winnerMetric} onChange={(e) => setAbTest({ ...abTest, winnerMetric: e.target.value as any })} className="border border-ink-200 rounded px-1 py-0.5 text-xs">
                      <option value="open">打开率</option>
                      <option value="click">点击率</option>
                    </select>
                  </label>
                  <label className="text-xs flex items-center gap-1">
                    样本 %:
                    <input type="number" min={5} max={50} value={abTest.sampleSize} onChange={(e) => setAbTest({ ...abTest, sampleSize: Number(e.target.value) })} className="w-16 border border-ink-200 rounded px-1 py-0.5 text-xs" />
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Compliance pre-flight */}
          {complianceIssues.length > 0 && (
            <div className="border border-orange-300 bg-orange-50 rounded p-3">
              <div className="text-xs font-medium text-orange-800 mb-1">⚠️ 合规检查发现 {complianceIssues.length} 项问题</div>
              <ul className="text-[11px] text-orange-700 list-disc pl-4 space-y-0.5">
                {complianceIssues.map((iss, i) => <li key={i}>{iss}</li>)}
              </ul>
            </div>
          )}
          {complianceIssues.length === 0 && form.bodyBlocks.length > 0 && (
            <div className="border border-emerald-300 bg-emerald-50 rounded p-2 text-xs text-emerald-800">✓ 通过合规预检</div>
          )}

          {/* Send test + schedule */}
          <div className="flex flex-wrap gap-2 items-center pt-2 border-t border-ink-100">
            <input disabled placeholder="测试发送接口尚未配置" className="flex-1 min-w-[200px] border border-ink-200 rounded px-2 py-1 text-xs disabled:bg-cream-50 disabled:text-ink-400" />
            <button type="button" disabled title="测试发送接口尚未配置" className="text-xs border border-ink-200 px-3 py-1.5 rounded text-ink-400 disabled:cursor-not-allowed">测试发送尚未配置</button>
            <button type="button" onClick={() => setScheduling(!scheduling)} className="text-xs border border-ink-200 hover:bg-cream-50 px-3 py-1.5 rounded">🕒 {schedule.mode === 'now' ? '定时发送' : `已安排 (${schedule.mode})`}</button>
          </div>

          {scheduling && (
            <div className="border border-ink-100 rounded p-3 bg-white space-y-2">
              <div className="flex gap-2 text-xs">
                {(['now', 'schedule', 'smart'] as const).map((m) => (
                  <label key={m} className="flex items-center gap-1">
                    <input type="radio" checked={schedule.mode === m} onChange={() => setSchedule({ ...schedule, mode: m })} />
                    {m === 'now' ? '立即发送' : m === 'schedule' ? '指定时间' : '智能时段'}
                  </label>
                ))}
              </div>
              {schedule.mode === 'schedule' && (
                <div className="grid grid-cols-3 gap-2">
                  <input type="date" value={schedule.date} onChange={(e) => setSchedule({ ...schedule, date: e.target.value })} className="border border-ink-200 rounded px-2 py-1 text-xs" />
                  <input type="time" value={schedule.time} onChange={(e) => setSchedule({ ...schedule, time: e.target.value })} className="border border-ink-200 rounded px-2 py-1 text-xs" />
                  <select value={schedule.timezone} onChange={(e) => setSchedule({ ...schedule, timezone: e.target.value })} className="border border-ink-200 rounded px-2 py-1 text-xs">
                    <option value="Asia/Shanghai">Asia/Shanghai</option>
                    <option value="America/Los_Angeles">America/Los_Angeles</option>
                    <option value="America/New_York">America/New_York</option>
                    <option value="Europe/London">Europe/London</option>
                  </select>
                </div>
              )}
              <label className="text-xs flex items-center gap-1">
                节流: 在
                <input type="number" min={0} max={24} value={schedule.throttleHours} onChange={(e) => setSchedule({ ...schedule, throttleHours: Number(e.target.value) })} className="w-16 border border-ink-200 rounded px-1 py-0.5 text-xs" />
                小时内均匀发送 (0 = 立即全部)
              </label>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button onClick={() => setCreating(false)} className="text-sm text-ink-500 px-3 py-1.5">取消</button>
            <button onClick={create} disabled={!form.name || !form.subject} className="bg-claude-orange text-white px-4 py-1.5 rounded text-sm disabled:opacity-50">创建</button>
          </div>
        </div>
      )}

      {/* Past-campaign performance tiles */}
      {campaignLoadError && (
        <LoadError title="邮件活动读取失败" message={campaignLoadError} onRetry={() => void loadCampaigns()} />
      )}
      {!campaignLoadError && campaigns.length === 0 ? <Empty hint="还没有活动" /> : campaigns.length > 0 && (
        <div className="space-y-2">
          {campaigns.map((c) => {
            const openRate = c.sentCount ? c.openCount / c.sentCount : 0;
            const clickRate = c.sentCount ? c.clickCount / c.sentCount : 0;
            const status = emailCampaignStatus(c.status);
            return (
              <div key={c.id} className="border border-ink-100 rounded-lg p-4 bg-white hover:border-ink-200">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-medium">{c.name}</div>
                    <div className="text-xs text-ink-500">
                      {c.subject} · <span className={`px-1.5 py-0.5 rounded ${status.tone}`}>{status.label}</span>
                      {c.sentAt && <span className="ml-2">{fmtDateTime(c.sentAt)}</span>}
                    </div>
                    {c.status === 'failed' && (
                      <div className="mt-1 text-xs text-red-700" role="alert">活动发送失败，请检查邮件服务配置后再决定后续处理。</div>
                    )}
                  </div>
                  <div className="flex gap-2">
                    {canLaunchEmailCampaign(c.status) && (
                      <button disabled={campaignAction !== null} onClick={() => launch(c.id)} className="text-sm bg-claude-orange text-white px-3 py-1.5 rounded disabled:opacity-50">
                        {campaignAction?.id === c.id && campaignAction.kind === 'launch' ? '提交中…' : c.status === 'paused' ? '继续发送' : '发送'}
                      </button>
                    )}
                    {c.status === 'sending' && (
                      <button disabled={campaignAction !== null} onClick={() => pause(c.id)} className="text-sm border border-ink-200 px-3 py-1.5 rounded disabled:opacity-50">
                        {campaignAction?.id === c.id && campaignAction.kind === 'pause' ? '暂停中…' : '暂停'}
                      </button>
                    )}
                  </div>
                </div>
                {c.totalRecipients > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 mt-3 text-center">
                    <Metric label="收件" value={c.totalRecipients} />
                    <Metric label="已送达" value={c.sentCount} />
                    <Metric label="打开率" value={c.openCount} pct={openRate} highlight={openRate >= 0.2} />
                    <Metric label="点击率" value={c.clickCount} pct={clickRate} highlight={clickRate >= 0.05} />
                    <Metric label="退订" value={c.unsubscribeCount} />
                    <Metric label="退信" value={c.bounceCount ?? 0} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

type Block =
  | { type: 'paragraph'; text: string }
  | { type: 'image'; url: string }
  | { type: 'button'; text: string; url: string }
  | { type: 'divider' };

function newBlock(type: Block['type']): Block {
  if (type === 'paragraph') return { type, text: '' };
  if (type === 'image') return { type, url: '' };
  if (type === 'button') return { type, text: '点击查看', url: 'https://' };
  return { type: 'divider' };
}

function renderBlocks(blocks: Block[]): string {
  return blocks.map((b) => {
    if (b.type === 'paragraph') return `<p>${escapeHtml(b.text)}</p>`;
    if (b.type === 'image') return b.url ? `<img src="${escapeAttr(b.url)}" alt="" style="max-width:100%" />` : '';
    if (b.type === 'button') return `<p><a href="${escapeAttr(b.url)}" style="background:#d97706;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block">${escapeHtml(b.text)}</a></p>`;
    return '<hr style="border:none;border-top:1px solid #e5e5e5;margin:16px 0" />';
  }).join('\n');
}

function escapeHtml(s: string) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escapeAttr(s: string) { return s.replace(/"/g, '&quot;'); }

function PreviewPane({ mode, subject, preheader, bodyHtml }: { mode: 'mobile' | 'desktop' | 'inbox'; subject: string; preheader: string; bodyHtml: string }) {
  if (mode === 'inbox') {
    return (
      <div className="border border-ink-200 rounded bg-white">
        <div className="border-b border-ink-100 p-3 hover:bg-cream-50 cursor-pointer">
          <div className="flex items-center justify-between">
            <div className="font-medium text-sm">您的品牌</div>
            <div className="text-[11px] text-ink-400">下午 2:34</div>
          </div>
          <div className="text-sm text-ink-900 truncate">{subject || '(无主题)'}</div>
          <div className="text-xs text-ink-500 truncate">{preheader || '(无预览文本 — Gmail 将显示正文开头)'}</div>
        </div>
        <div className="border-b border-ink-100 p-3 opacity-50">
          <div className="flex items-center justify-between"><div className="font-medium text-sm">其他发件人</div><div className="text-[11px] text-ink-400">上午 11:02</div></div>
          <div className="text-sm">…您的活动会显示在收件箱列表中…</div>
        </div>
      </div>
    );
  }
  const width = mode === 'mobile' ? 'max-w-[360px]' : 'max-w-full';
  return (
    <div className={`border border-ink-200 rounded bg-white mx-auto ${width}`}>
      <div className="border-b border-ink-100 p-3 bg-cream-50">
        <div className="text-xs text-ink-500 mb-1">主题</div>
        <div className="text-sm font-medium">{subject || '(无主题)'}</div>
        {preheader && <div className="text-xs text-ink-500 mt-1">{preheader}</div>}
      </div>
      <div className="p-4 text-sm" dangerouslySetInnerHTML={{ __html: bodyHtml || '<p style="color:#999">(正文为空)</p>' }} />
    </div>
  );
}

function Metric({ label, value, pct, highlight }: { label: string; value: number; pct?: number; highlight?: boolean }) {
  return (
    <div className={`rounded p-2 ${highlight ? 'bg-emerald-50 ring-1 ring-emerald-200' : 'bg-cream-50'}`}>
      <div className="text-lg font-semibold">{value}</div>
      <div className="text-[11px] text-ink-500">{label}{pct != null ? ` ${(pct * 100).toFixed(1)}%` : ''}</div>
    </div>
  );
}

function ContactsTab() {
  const [contacts, setContacts] = useState<any[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [search, setSearch] = useState('');
  const [importing, setImporting] = useState(false);
  const [csv, setCsv] = useState('');

  const load = useCallback(() => {
    emailApi.listContacts({ search, limit: 100 }).then(setContacts).catch(() => {});
    emailApi.contactStats().then(setStats).catch(() => {});
  }, [search]);
  useEffect(() => { load(); }, [load]);

  const doImport = async () => {
    const rows = csv.trim().split('\n').map((line) => {
      const [email, firstName, lastName] = line.split(',').map((s) => s.trim());
      return { email, firstName, lastName };
    }).filter((r) => r.email?.includes('@'));
    const r = await emailApi.bulkImport(rows);
    toast.success(`导入 ${r.imported} 个,跳过 ${r.skipped} 个`);
    setImporting(false); setCsv(''); load();
  };

  return (
    <div className="space-y-4">
      {stats && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <StatBox label="总联系人" value={stats.total} />
          <StatBox label="已订阅" value={stats.subscribed} />
          <StatBox label="已退订" value={stats.unsubscribed} />
          <StatBox label="退信" value={stats.bounced} />
        </div>
      )}
      <div className="flex justify-between items-center gap-2">
        <input placeholder="搜索邮箱…" value={search} onChange={(e) => setSearch(e.target.value)} className="flex-1 border border-ink-200 rounded px-3 py-2 text-sm" />
        <button onClick={() => setImporting(!importing)} className="text-sm border border-ink-200 px-3 py-2 rounded hover:bg-cream-50">批量导入</button>
      </div>
      {importing && (
        <div className="border border-ink-200 rounded-lg p-4">
          <p className="text-xs text-ink-500 mb-2">每行: email, firstName, lastName</p>
          <textarea value={csv} onChange={(e) => setCsv(e.target.value)} rows={6} className="w-full border border-ink-200 rounded px-3 py-2 text-sm font-mono" placeholder="john@example.com, John, Doe" />
          <div className="flex justify-end mt-2"><button onClick={doImport} className="bg-claude-orange text-white px-4 py-1.5 rounded text-sm">导入</button></div>
        </div>
      )}
      {contacts.length === 0 ? <Empty hint="无联系人" /> : (
        <table className="w-full text-sm">
          <thead className="text-left text-ink-600 text-xs uppercase"><tr><th className="py-2 px-3">邮箱</th><th className="py-2 px-3">姓名</th><th className="py-2 px-3">标签</th><th className="py-2 px-3">订阅</th><th className="py-2 px-3">来源</th></tr></thead>
          <tbody>
            {contacts.map((c) => (
              <tr key={c.id} className="border-t border-ink-100">
                <td className="py-2 px-3">{c.email}</td>
                <td className="py-2 px-3">{[c.firstName, c.lastName].filter(Boolean).join(' ') || '—'}</td>
                <td className="py-2 px-3">{(c.tags ?? []).map((t: string) => <span key={t} className="text-xs bg-cream-100 px-1.5 py-0.5 rounded mr-1">{t}</span>)}</td>
                <td className="py-2 px-3">{c.subscribed ? '✓' : <span className="text-ink-400">退订</span>}</td>
                <td className="py-2 px-3 text-xs text-ink-500">{c.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function SegmentsTab() {
  const [segments, setSegments] = useState<any[]>([]);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', tag: '' });
  const load = useCallback(() => { emailApi.listSegments().then(setSegments).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);
  const create = async () => {
    const filter = form.tag ? { all: [{ field: 'tags', op: 'includes', value: form.tag }] } : {};
    await emailApi.createSegment({ name: form.name, filter });
    setCreating(false); setForm({ name: '', tag: '' }); load();
  };
  const count = async (id: string) => { const r = await emailApi.countSegment(id); toast.info(`匹配 ${r.count} 个联系人`); load(); };
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><button onClick={() => setCreating(true)} className="bg-claude-orange text-white px-4 py-2 rounded-md text-sm">+ 新建分群</button></div>
      {creating && (
        <div className="border border-ink-200 rounded-lg p-4 space-y-3">
          <input placeholder="分群名" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
          <input placeholder="按标签过滤（如 amazon_buyer）" value={form.tag} onChange={(e) => setForm({ ...form, tag: e.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
          <div className="flex justify-end gap-2"><button onClick={() => setCreating(false)} className="text-sm text-ink-500 px-3 py-1.5">取消</button><button onClick={create} disabled={!form.name} className="bg-claude-orange text-white px-4 py-1.5 rounded text-sm disabled:opacity-50">创建</button></div>
        </div>
      )}
      {segments.length === 0 ? <Empty hint="无分群" /> : (
        <div className="space-y-2">
          {segments.map((s) => (
            <div key={s.id} className="border border-ink-100 rounded-lg p-4 flex items-center justify-between">
              <div>
                <div className="font-medium">{s.name}</div>
                <div className="text-xs text-ink-500">{s.cachedCount != null ? `${s.cachedCount} 联系人` : '未计算'}</div>
              </div>
              <button onClick={() => count(s.id)} className="text-sm border border-ink-200 px-3 py-1.5 rounded">重新统计</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TemplatesTab() {
  const [templates, setTemplates] = useState<any[]>([]);
  const [editing, setEditing] = useState<any>(null);
  const load = useCallback(() => { emailApi.listTemplates().then(setTemplates).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);
  const save = async () => { await emailApi.upsertTemplate(editing); setEditing(null); load(); };
  const useStarter = (s: typeof STARTER_TEMPLATES[number]) => {
    setEditing({ name: s.name, subject: s.subject, bodyHtml: s.body });
  };
  return (
    <div className="space-y-4">
      {/* Starter template gallery */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-medium text-ink-700">起始模板库</h3>
          <button onClick={() => setEditing({ name: '', subject: '', bodyHtml: '<p>Hi {{firstName}},</p>' })} className="bg-claude-orange text-white px-3 py-1.5 rounded-md text-xs">+ 空白模板</button>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {STARTER_TEMPLATES.map((s) => (
            <button key={s.key} onClick={() => useStarter(s)} className="border border-ink-200 rounded-lg p-3 text-left hover:border-claude-orange hover:bg-cream-50 transition-colors">
              <div className="font-medium text-sm">{s.name}</div>
              <div className="text-[11px] text-ink-500 mt-1 line-clamp-2">{s.preview}</div>
              <div className="text-[10px] text-claude-orange mt-2">使用 →</div>
            </button>
          ))}
        </div>
      </div>

      {editing && (
        <div className="border border-ink-200 rounded-lg p-4 space-y-3 bg-white">
          <input placeholder="模板名" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
          <input placeholder="主题" value={editing.subject} onChange={(e) => setEditing({ ...editing, subject: e.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm" />
          <textarea value={editing.bodyHtml} onChange={(e) => setEditing({ ...editing, bodyHtml: e.target.value })} rows={8} className="w-full border border-ink-200 rounded px-3 py-2 text-sm font-mono" />
          <p className="text-xs text-ink-500">变量: {'{{firstName}}'} {'{{email}}'} {'{{unsubscribeUrl}}'}</p>
          <div className="flex justify-end gap-2"><button onClick={() => setEditing(null)} className="text-sm text-ink-500 px-3 py-1.5">取消</button><button onClick={save} disabled={!editing.name} className="bg-claude-orange text-white px-4 py-1.5 rounded text-sm disabled:opacity-50">保存</button></div>
        </div>
      )}

      <div>
        <h3 className="text-sm font-medium text-ink-700 mb-2">我的模板</h3>
        {templates.length === 0 ? <Empty hint="无模板 — 选择起始模板开始" /> : (
          <div className="grid grid-cols-2 gap-3">
            {templates.map((t) => (
              <div key={t.id} className="border border-ink-100 rounded-lg p-4 cursor-pointer hover:border-claude-orange bg-white" onClick={() => setEditing(t)}>
                <div className="font-medium">{t.name}</div>
                <div className="text-xs text-ink-500 mt-1">{t.subject}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StatBox({ label, value }: { label: string; value: number }) {
  return <div className="border border-ink-100 bg-white rounded-lg p-3"><div className="text-xl font-semibold">{value}</div><div className="text-xs text-ink-500">{label}</div></div>;
}
function Empty({ hint }: { hint: string }) {
  return <EmptyState variant="card" icon={<EmptyInbox />} title={hint} />;
}

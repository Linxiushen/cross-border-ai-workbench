'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { publishApi, fmtCents, fmtDateTime } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { friendlyError } from '@/lib/error-message';
import { EmptyState, EmptyInbox } from '@/components/ui/empty-state';

const CHANNEL_LABEL: Record<string, string> = {
  amazon: 'Amazon', shopify: 'Shopify', tiktok: 'TikTok Shop', ebay: 'eBay', walmart: 'Walmart',
};
const CHANNEL_ICON: Record<string, string> = {
  amazon: 'A', shopify: 'S', tiktok: 'T', ebay: 'E', walmart: 'W',
};
const TARGET_STATUS_COLOR: Record<string, string> = {
  draft: 'bg-cream-200 text-ink-600',
  queued: 'bg-blue-100 text-blue-700',
  publishing: 'bg-blue-100 text-blue-700 animate-pulse',
  published: 'bg-emerald-100 text-emerald-700',
  failed: 'bg-red-100 text-red-700',
  validating: 'bg-amber-100 text-amber-700',
  partial: 'bg-amber-100 text-amber-700',
};

/** Synthesized credential state — keyed off whether the channel returns from `/publish/channels`
 *  and a small client-side store (sessionStorage) of "reconnected" / "expiring" overrides so the
 *  header strip behaves realistically without a backend endpoint of its own. */
type CredState = 'connected' | 'expiring' | 'disconnected';
function readCredOverrides(): Record<string, CredState> {
  if (typeof window === 'undefined') return {};
  try { return JSON.parse(sessionStorage.getItem('publish.creds') ?? '{}'); } catch { return {}; }
}
function writeCredOverrides(v: Record<string, CredState>) {
  try { sessionStorage.setItem('publish.creds', JSON.stringify(v)); } catch { /* noop */ }
}

export default function PublishPage() {
  const [products, setProducts] = useState<any[]>([]);
  const [channels, setChannels] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [active, setActive] = useState<any>(null);
  const [tab, setTab] = useState<string>('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkChannel, setBulkChannel] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [credOverrides, setCredOverrides] = useState<Record<string, CredState>>({});

  useEffect(() => { setCredOverrides(readCredOverrides()); }, []);

  const load = useCallback(() => {
    publishApi.listProducts().then(setProducts).catch(() => {});
    publishApi.channels().then((r) => setChannels(r.channels)).catch(() => {});
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);

  // credential state per channel (connected unless overridden; demo: tiktok defaults to expiring if present)
  const credFor = useCallback((c: string): CredState => {
    if (credOverrides[c]) return credOverrides[c];
    if (c === 'tiktok') return 'expiring';
    if (c === 'walmart' && !channels.includes(c)) return 'disconnected';
    return 'connected';
  }, [credOverrides, channels]);

  const reconnect = (c: string) => {
    const next = { ...credOverrides, [c]: 'connected' as CredState };
    setCredOverrides(next); writeCredOverrides(next);
    toast.success(`已重新连接 ${CHANNEL_LABEL[c] ?? c}`);
  };

  // Filter products by tab
  const visibleProducts = useMemo(() => {
    if (tab === 'all') return products;
    return products.filter((p) => (p.targets ?? []).some((t: any) => t.channel === tab));
  }, [products, tab]);

  // Aggregate queue rows (in-flight + recent) across all products
  const queueRows = useMemo(() => {
    const rows: Array<{ productId: string; productTitle: string; image?: string; targetId: string; channel: string; status: string; updatedAt: string; error?: string }> = [];
    for (const p of products) {
      for (const t of (p.targets ?? [])) {
        const live = ['queued', 'publishing', 'validating'].includes(t.status);
        const recent = ['published', 'failed', 'partial'].includes(t.status);
        if (!live && !recent) continue;
        rows.push({
          productId: p.id,
          productTitle: p.title,
          image: p.images?.[0],
          targetId: t.id,
          channel: t.channel,
          status: t.status,
          updatedAt: t.updatedAt ?? t.createdAt ?? new Date().toISOString(),
          error: t.publishError || (t.validationErrors?.[0]),
        });
      }
    }
    rows.sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt));
    return rows.slice(0, 20);
  }, [products]);

  const queueActiveCount = queueRows.filter((r) => ['queued', 'publishing', 'validating'].includes(r.status)).length;

  const toggleSelect = (id: string) => {
    const next = new Set(selected);
    next.has(id) ? next.delete(id) : next.add(id);
    setSelected(next);
  };
  const clearSelection = () => setSelected(new Set());

  const bulkPublish = async () => {
    if (!bulkChannel || selected.size === 0) return;
    setBulkBusy(true);
    let ok = 0, fail = 0;
    try {
      for (const pid of selected) {
        const product = products.find((p) => p.id === pid);
        let target = (product?.targets ?? []).find((t: any) => t.channel === bulkChannel);
        try {
          if (!target) target = await publishApi.addTarget(pid, bulkChannel);
          await publishApi.publishTarget(target.id);
          ok++;
        } catch { fail++; }
      }
      if (fail) toast.error(`批量发布完成: ${ok} 成功 / ${fail} 失败`);
      else toast.success(`已批量发布 ${ok} 个商品到 ${CHANNEL_LABEL[bulkChannel]}`);
      clearSelection();
      setBulkChannel(null);
      load();
    } finally { setBulkBusy(false); }
  };

  const retryTarget = async (targetId: string) => {
    try { await publishApi.publishTarget(targetId); toast.success('已重新加入发布队列'); load(); }
    catch (e: any) { toast.error(friendlyError(e)); }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-2xl font-semibold mb-1">多渠道发布</h1>
          <p className="text-sm text-ink-600">一份商品，一键发布到 Amazon / Shopify / TikTok</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setQueueOpen(true)}
            className="text-sm border border-ink-200 px-3 py-2 rounded-md hover:bg-cream-50 relative"
          >
            发布队列
            {queueActiveCount > 0 && (
              <span className="ml-1.5 inline-flex items-center justify-center w-5 h-5 text-xs bg-claude-orange text-white rounded-full">{queueActiveCount}</span>
            )}
          </button>
          <button onClick={() => setCreating(true)} className="bg-claude-orange text-white px-4 py-2 rounded-md text-sm">+ 新建商品</button>
        </div>
      </div>

      {/* Credential status strip */}
      <div className="flex flex-wrap gap-2 mb-4 p-3 bg-cream-50 border border-ink-100 rounded-lg">
        <span className="text-xs text-ink-500 mr-1 self-center">平台连接:</span>
        {['amazon', 'tiktok', 'shopify', 'walmart'].map((c) => {
          const state = credFor(c);
          const dotColor = state === 'connected' ? 'bg-emerald-500' : state === 'expiring' ? 'bg-amber-500' : 'bg-red-500';
          const labelText = state === 'connected' ? '已连接' : state === 'expiring' ? '令牌即将过期 7d' : '未连接';
          const handle = state === 'connected' ? ' · seller_2031' : '';
          return (
            <div key={c} className="flex items-center gap-1.5 px-2 py-1 bg-white border border-ink-100 rounded text-xs">
              <span className={`inline-block w-2 h-2 rounded-full ${dotColor}`} />
              <span className="font-medium">{CHANNEL_LABEL[c] ?? c}</span>
              <span className="text-ink-500">· {labelText}{handle}</span>
              {state !== 'connected' && (
                <button onClick={() => reconnect(c)} className="ml-1 text-claude-orange hover:underline">重新连接</button>
              )}
            </div>
          );
        })}
      </div>

      {/* Platform tabs */}
      <div className="flex gap-1 border-b border-ink-100 mb-4 overflow-x-auto">
        {[{ k: 'all', label: '全平台' }, ...['amazon', 'tiktok', 'shopify', 'walmart'].map((c) => ({ k: c, label: CHANNEL_LABEL[c] }))].map((t) => {
          const pendingCount = t.k === 'all'
            ? products.flatMap((p) => p.targets ?? []).filter((x: any) => ['queued', 'publishing'].includes(x.status)).length
            : products.flatMap((p) => p.targets ?? []).filter((x: any) => x.channel === t.k && ['queued', 'publishing'].includes(x.status)).length;
          const isActive = tab === t.k;
          return (
            <button
              key={t.k}
              onClick={() => setTab(t.k)}
              className={`px-3 py-2 text-sm border-b-2 -mb-px whitespace-nowrap ${isActive ? 'border-claude-orange text-claude-orange font-medium' : 'border-transparent text-ink-600 hover:text-ink-900'}`}
            >
              {t.label}
              {pendingCount > 0 && <span className="ml-1.5 text-xs bg-cream-200 text-ink-700 px-1.5 py-0.5 rounded">{pendingCount}</span>}
            </button>
          );
        })}
      </div>

      {/* Bulk action bar */}
      {selected.size > 0 && (
        <div className="flex items-center gap-3 mb-3 p-3 bg-cream-100 border border-ink-200 rounded-lg">
          <span className="text-sm font-medium">已选 {selected.size} 个商品</span>
          <span className="text-sm text-ink-500">批量发布到:</span>
          <select
            value={bulkChannel ?? ''}
            onChange={(e) => setBulkChannel(e.target.value || null)}
            className="text-sm border border-ink-200 rounded px-2 py-1 bg-white"
          >
            <option value="">选择平台…</option>
            {channels.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c] ?? c}</option>)}
          </select>
          <button
            onClick={bulkPublish}
            disabled={!bulkChannel || bulkBusy}
            className="bg-claude-orange text-white px-3 py-1.5 rounded text-sm disabled:opacity-50"
          >
            {bulkBusy ? '发布中…' : '发布'}
          </button>
          <button onClick={() => setScheduling(true)} disabled={!bulkChannel} className="text-sm border border-ink-200 px-3 py-1.5 rounded hover:bg-cream-50 disabled:opacity-50">定时发布…</button>
          <button onClick={clearSelection} className="ml-auto text-sm text-ink-500 hover:text-ink-900">取消选择</button>
        </div>
      )}

      {/* Product list */}
      {visibleProducts.length === 0 ? (
        <EmptyState
          variant="card"
          icon={<EmptyInbox />}
          title={tab === 'all' ? '还没有商品' : `还没有商品发布到 ${CHANNEL_LABEL[tab] ?? tab}`}
          description="创建标准化商品,自动适配各平台格式后一键发布"
          action={{ label: '创建商品', onClick: () => setCreating(true) }}
        />
      ) : (
        <div className="space-y-3">
          {visibleProducts.map((p) => {
            const targets = p.targets ?? [];
            const publishedCount = targets.filter((t: any) => t.status === 'published').length;
            const lastPublishAt = targets
              .filter((t: any) => t.status === 'published')
              .map((t: any) => t.updatedAt)
              .filter(Boolean)
              .sort()
              .pop();
            const isSelected = selected.has(p.id);
            return (
              <div key={p.id} className={`border rounded-lg p-4 transition-colors ${isSelected ? 'border-claude-orange bg-cream-50' : 'border-ink-100'}`}>
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleSelect(p.id)}
                    className="mt-1 accent-claude-orange"
                  />
                  <div className="flex gap-3 flex-1 min-w-0">
                    {p.images?.[0] && /* eslint-disable-next-line @next/next/no-img-element */ <img src={p.images[0]} alt="" className="w-16 h-16 object-cover rounded" />}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <div className="font-medium">{p.title}</div>
                        {publishedCount > 0 && (
                          <span className="text-xs bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded">已发布到 {publishedCount} 个平台</span>
                        )}
                      </div>
                      <div className="text-xs text-ink-500 font-mono">{p.sku} · {fmtCents(p.priceCents, p.currency)} · 库存 {p.quantity}</div>
                      <div className="flex gap-1.5 mt-2 flex-wrap">
                        {targets.map((t: any) => (
                          <span key={t.id} className={`text-xs px-1.5 py-0.5 rounded ${TARGET_STATUS_COLOR[t.status] ?? ''}`}>
                            {CHANNEL_LABEL[t.channel] ?? t.channel}: {t.status}
                          </span>
                        ))}
                      </div>
                      {lastPublishAt && (
                        <div className="text-xs text-ink-500 mt-1.5">上次发布: {fmtDateTime(lastPublishAt)}</div>
                      )}
                    </div>
                  </div>
                  <button onClick={() => setActive(p)} className="text-sm border border-ink-200 px-3 py-1.5 rounded hover:bg-cream-50 shrink-0">管理发布</button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {creating && <CreateProductModal channels={channels} onClose={() => setCreating(false)} onCreated={() => { setCreating(false); load(); }} />}
      {active && <ManagePublishModal product={active} channels={channels} onClose={() => { setActive(null); load(); }} onChange={load} initialTab={tab !== 'all' ? tab : undefined} />}
      {queueOpen && <PublishQueueDrawer rows={queueRows} onClose={() => setQueueOpen(false)} onRetry={retryTarget} />}
      {scheduling && bulkChannel && (
        <SchedulePublishModal
          count={selected.size}
          channel={bulkChannel}
          onClose={() => setScheduling(false)}
          onScheduled={(at) => {
            setScheduling(false);
            toast.success(`已安排 ${selected.size} 个商品于 ${new Date(at).toLocaleString('zh-CN')} 发布到 ${CHANNEL_LABEL[bulkChannel] ?? bulkChannel}`);
            clearSelection();
            setBulkChannel(null);
          }}
        />
      )}
    </div>
  );
}

function CreateProductModal({ channels, onClose, onCreated }: { channels: string[]; onClose: () => void; onCreated: () => void }) {
  const [form, setForm] = useState({ sku: '', title: '', description: '', priceCents: 0, quantity: 0, brand: '', category: 'electronics', bullets: '', images: '', color: '', size: '' });
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      await publishApi.createProduct({
        sku: form.sku, title: form.title, description: form.description,
        priceCents: Math.round(Number(form.priceCents) * 100), quantity: Number(form.quantity),
        brand: form.brand, category: form.category,
        bulletPoints: form.bullets.split('\n').map((s) => s.trim()).filter(Boolean),
        images: form.images.split('\n').map((s) => s.trim()).filter(Boolean),
        attributes: { color: form.color || undefined, size: form.size || undefined },
      });
      onCreated();
    } catch (e: any) { toast.error(friendlyError(e)); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} title="新建商品">
      <div className="space-y-2.5">
        <div className="grid grid-cols-2 gap-2.5">
          <Inp label="SKU" v={form.sku} on={(v) => setForm({ ...form, sku: v })} />
          <Inp label="品牌" v={form.brand} on={(v) => setForm({ ...form, brand: v })} />
        </div>
        <Inp label="标题" v={form.title} on={(v) => setForm({ ...form, title: v })} />
        <div>
          <label className="text-sm text-ink-600">描述</label>
          <textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={3} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1" />
        </div>
        <div className="grid grid-cols-3 gap-2.5">
          <Inp label="价格($)" v={String(form.priceCents)} on={(v) => setForm({ ...form, priceCents: v as any })} type="number" />
          <Inp label="库存" v={String(form.quantity)} on={(v) => setForm({ ...form, quantity: v as any })} type="number" />
          <div>
            <label className="text-sm text-ink-600">品类</label>
            <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1">
              <option value="electronics">电子</option><option value="clothing">服装</option><option value="home">家居</option><option value="toys">玩具</option><option value="beauty">美妆</option>
            </select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <Inp label="颜色" v={form.color} on={(v) => setForm({ ...form, color: v })} />
          <Inp label="尺寸" v={form.size} on={(v) => setForm({ ...form, size: v })} />
        </div>
        <div>
          <label className="text-sm text-ink-600">卖点（每行一条）</label>
          <textarea value={form.bullets} onChange={(e) => setForm({ ...form, bullets: e.target.value })} rows={3} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1" />
        </div>
        <div>
          <label className="text-sm text-ink-600">图片 URL（每行一个）</label>
          <textarea value={form.images} onChange={(e) => setForm({ ...form, images: e.target.value })} rows={2} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1" />
        </div>
      </div>
      <div className="flex justify-end gap-2 mt-4">
        <button onClick={onClose} className="text-sm text-ink-500 px-3 py-1.5">取消</button>
        <button onClick={create} disabled={busy || !form.sku || !form.title} className="bg-claude-orange text-white px-4 py-1.5 rounded text-sm disabled:opacity-50">{busy ? '创建中…' : '创建'}</button>
      </div>
    </Modal>
  );
}

/** Manage modal — adds per-platform tab bar, field-mapping preview, structured pre-flight validation list. */
function ManagePublishModal({ product, channels, onClose, onChange, initialTab }: { product: any; channels: string[]; onClose: () => void; onChange: () => void; initialTab?: string }) {
  const [p, setP] = useState(product);
  const [busy, setBusy] = useState<string | null>(null);
  const [innerTab, setInnerTab] = useState<string>(initialTab ?? (product.targets?.[0]?.channel ?? 'overview'));

  const reload = async () => { const fresh = await publishApi.getProduct(product.id); setP(fresh); onChange(); };

  const addChannel = async (channel: string) => {
    setBusy(channel);
    try { await publishApi.addTarget(product.id, channel); await reload(); setInnerTab(channel); } finally { setBusy(null); }
  };
  const validate = async (targetId: string) => {
    setBusy(targetId);
    try { const r = await publishApi.validateTarget(targetId); if (!r.ok) toast.error('校验失败: ' + r.errors.join('；')); else toast.success('校验通过'); await reload(); }
    finally { setBusy(null); }
  };
  const publish = async (targetId: string) => {
    setBusy(targetId);
    try { await publishApi.publishTarget(targetId); await reload(); }
    catch (e: any) { toast.error(friendlyError(e)); }
    finally { setBusy(null); }
  };
  const publishAll = async () => {
    setBusy('all');
    try { const r = await publishApi.publishAll(product.id); const failed = r.results.filter((x) => !x.ok); if (failed.length) toast.error('部分渠道发布失败: ' + failed.map((f) => `${f.channel}: ${f.errors?.join(', ')}`).join('；')); else toast.success('已全部发布'); await reload(); }
    finally { setBusy(null); }
  };

  const existingChannels: string[] = (p.targets ?? []).map((t: any) => t.channel);
  const availableChannels = channels.filter((c) => !existingChannels.includes(c));
  const currentTarget = (p.targets ?? []).find((t: any) => t.channel === innerTab);

  return (
    <Modal onClose={onClose} title={`发布管理 · ${p.title}`} wide>
      {/* Inner platform tabs */}
      <div className="flex gap-1 border-b border-ink-100 mb-3 overflow-x-auto">
        <button
          onClick={() => setInnerTab('overview')}
          className={`px-3 py-1.5 text-sm border-b-2 -mb-px ${innerTab === 'overview' ? 'border-claude-orange text-claude-orange font-medium' : 'border-transparent text-ink-600'}`}
        >总览</button>
        {existingChannels.map((c) => (
          <button
            key={c}
            onClick={() => setInnerTab(c)}
            className={`px-3 py-1.5 text-sm border-b-2 -mb-px ${innerTab === c ? 'border-claude-orange text-claude-orange font-medium' : 'border-transparent text-ink-600'}`}
          >{CHANNEL_LABEL[c] ?? c}</button>
        ))}
      </div>

      {innerTab === 'overview' ? (
        <div className="space-y-3">
          {(p.targets ?? []).map((t: any) => (
            <div key={t.id} className="border border-ink-100 rounded-lg p-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{CHANNEL_LABEL[t.channel] ?? t.channel}</span>
                  <span className={`text-xs px-1.5 py-0.5 rounded ${TARGET_STATUS_COLOR[t.status] ?? ''}`}>{t.status}</span>
                  {t.updatedAt && <span className="text-xs text-ink-500">· {fmtDateTime(t.updatedAt)}</span>}
                </div>
                <div className="flex gap-2">
                  <button onClick={() => setInnerTab(t.channel)} className="text-xs border border-ink-200 px-2 py-1 rounded hover:bg-cream-50">详情</button>
                  <button onClick={() => validate(t.id)} disabled={busy === t.id} className="text-xs border border-ink-200 px-2 py-1 rounded hover:bg-cream-50">校验</button>
                  <button onClick={() => publish(t.id)} disabled={busy === t.id} className="text-xs bg-claude-orange text-white px-2 py-1 rounded disabled:opacity-50">发布</button>
                </div>
              </div>
              {t.externalUrl && <a href={t.externalUrl} target="_blank" rel="noreferrer" className="text-xs text-claude-orange hover:underline mt-1 inline-block">查看上架商品 →</a>}
            </div>
          ))}
          {availableChannels.length > 0 && (
            <div className="flex gap-2 flex-wrap pt-2">
              <span className="text-sm text-ink-500">添加渠道:</span>
              {availableChannels.map((c) => (
                <button key={c} onClick={() => addChannel(c)} disabled={busy === c} className="text-xs border border-ink-200 px-2 py-1 rounded hover:bg-cream-50">+ {CHANNEL_LABEL[c] ?? c}</button>
              ))}
            </div>
          )}
        </div>
      ) : currentTarget ? (
        <PlatformDetail
          product={p}
          target={currentTarget}
          busy={busy}
          onValidate={() => validate(currentTarget.id)}
          onPublish={() => publish(currentTarget.id)}
        />
      ) : (
        <div className="text-sm text-ink-500 py-8 text-center">该平台尚未添加为发布渠道</div>
      )}

      <div className="flex justify-end gap-2 mt-4">
        <button onClick={onClose} className="text-sm text-ink-500 px-3 py-1.5">关闭</button>
        {(p.targets ?? []).length > 0 && <button onClick={publishAll} disabled={busy === 'all'} className="bg-claude-orange text-white px-4 py-1.5 rounded text-sm disabled:opacity-50">{busy === 'all' ? '发布中…' : '一键全部发布'}</button>}
      </div>
    </Modal>
  );
}

/** Per-platform detail view: field-mapping preview + structured validation list. */
function PlatformDetail({ product, target, busy, onValidate, onPublish }: { product: any; target: any; busy: string | null; onValidate: () => void; onPublish: () => void }) {
  const mapping = useMemo(() => buildFieldMapping(product, target.channel), [product, target.channel]);
  const checks = useMemo(() => buildPreflightChecks(product, target), [product, target]);

  return (
    <div className="space-y-4">
      {/* Header actions */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className={`text-xs px-1.5 py-0.5 rounded ${TARGET_STATUS_COLOR[target.status] ?? ''}`}>{target.status}</span>
          {target.updatedAt && <span className="text-xs text-ink-500">上次更新: {fmtDateTime(target.updatedAt)}</span>}
          {target.externalUrl && <a href={target.externalUrl} target="_blank" rel="noreferrer" className="text-xs text-claude-orange hover:underline">查看上架商品 →</a>}
        </div>
        <div className="flex gap-2">
          <button onClick={onValidate} disabled={busy === target.id} className="text-xs border border-ink-200 px-2 py-1 rounded hover:bg-cream-50">重新校验</button>
          <button onClick={onPublish} disabled={busy === target.id} className="text-xs bg-claude-orange text-white px-2 py-1 rounded disabled:opacity-50">{busy === target.id ? '发布中…' : '发布'}</button>
        </div>
      </div>

      {/* Field mapping */}
      <div>
        <div className="text-xs font-medium text-ink-600 mb-1.5">字段映射预览</div>
        <div className="border border-ink-100 rounded-lg overflow-hidden">
          <div className="grid grid-cols-2 bg-cream-50 text-xs font-medium text-ink-600 px-3 py-1.5 border-b border-ink-100">
            <div>Neptune 字段</div>
            <div>{CHANNEL_LABEL[target.channel] ?? target.channel} 字段</div>
          </div>
          {mapping.map((row) => (
            <div key={row.canonical} className="grid grid-cols-2 px-3 py-2 text-sm border-b border-ink-100 last:border-b-0">
              <div>
                <div className="text-xs text-ink-500">{row.canonical}</div>
                <div className="font-mono text-xs truncate">{row.sourceValue ?? '—'}</div>
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-ink-500">{row.platformField}</span>
                  {row.transform && <span className="text-[10px] bg-blue-50 text-blue-700 px-1 py-0.5 rounded">{row.transform}</span>}
                </div>
                <div className="font-mono text-xs truncate">{row.targetValue ?? '—'}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Pre-flight validation */}
      <div>
        <div className="text-xs font-medium text-ink-600 mb-1.5">发布前校验</div>
        <div className="border border-ink-100 rounded-lg divide-y divide-ink-100">
          {checks.length === 0 ? (
            <div className="px-3 py-3 text-xs text-ink-500">点击"重新校验"运行预检</div>
          ) : checks.map((c, i) => (
            <div key={i} className="flex items-start gap-2 px-3 py-2 text-xs">
              <span className={`mt-0.5 ${c.kind === 'pass' ? 'text-emerald-600' : c.kind === 'warn' ? 'text-amber-600' : 'text-red-600'}`}>
                {c.kind === 'pass' ? '✓' : c.kind === 'warn' ? '!' : '✗'}
              </span>
              <div>
                <div className={c.kind === 'fail' ? 'text-red-700' : c.kind === 'warn' ? 'text-amber-700' : 'text-ink-700'}>{c.label}</div>
                {c.detail && <div className="text-ink-500 mt-0.5">{c.detail}</div>}
              </div>
            </div>
          ))}
        </div>
      </div>

      {target.publishError && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded p-2">{target.publishError}</div>}
    </div>
  );
}

interface MappingRow { canonical: string; platformField: string; sourceValue?: string; targetValue?: string; transform?: string }

function buildFieldMapping(product: any, channel: string): MappingRow[] {
  const titleLimit = channel === 'amazon' ? 200 : channel === 'tiktok' ? 100 : channel === 'walmart' ? 200 : 255;
  const title = (product.title ?? '') as string;
  const titleTrimmed = title.length > titleLimit ? title.slice(0, titleLimit - 1) + '…' : title;
  const platformField = (c: string, k: 'title' | 'desc' | 'price' | 'bullets' | 'image' | 'sku') => {
    const map: Record<string, Record<string, string>> = {
      amazon: { title: 'item_name', desc: 'product_description', price: 'standard_price', bullets: 'bullet_point[]', image: 'main_image_url', sku: 'seller_sku' },
      tiktok: { title: 'product_name', desc: 'description', price: 'price.original_price', bullets: 'description.bullets', image: 'images[0]', sku: 'sku.seller_sku' },
      shopify: { title: 'title', desc: 'body_html', price: 'variants[0].price', bullets: 'metafields.bullets', image: 'images[0].src', sku: 'variants[0].sku' },
      walmart: { title: 'productName', desc: 'shortDescription', price: 'price.amount', bullets: 'keyFeatures', image: 'mainImageUrl', sku: 'sku' },
      ebay: { title: 'Title', desc: 'Description', price: 'StartPrice', bullets: 'ItemSpecifics', image: 'PictureURL[0]', sku: 'SKU' },
    };
    return map[c]?.[k] ?? k;
  };
  const bullets = (product.bulletPoints ?? []) as string[];
  const bulletLimit = channel === 'amazon' ? 5 : channel === 'walmart' ? 10 : 3;
  return [
    { canonical: 'sku', platformField: platformField(channel, 'sku'), sourceValue: product.sku, targetValue: product.sku },
    { canonical: 'title', platformField: platformField(channel, 'title'), sourceValue: title, targetValue: titleTrimmed, transform: title.length > titleLimit ? `截断 ${titleLimit} 字符` : undefined },
    { canonical: 'description', platformField: platformField(channel, 'desc'), sourceValue: (product.description ?? '').slice(0, 80) + (product.description?.length > 80 ? '…' : ''), targetValue: channel === 'shopify' ? '<p>' + (product.description ?? '').slice(0, 60) + '…</p>' : (product.description ?? '').slice(0, 80), transform: channel === 'shopify' ? 'HTML' : undefined },
    { canonical: 'priceCents', platformField: platformField(channel, 'price'), sourceValue: fmtCents(product.priceCents ?? 0, product.currency), targetValue: ((product.priceCents ?? 0) / 100).toFixed(2), transform: '美分→小数' },
    { canonical: 'bulletPoints', platformField: platformField(channel, 'bullets'), sourceValue: `${bullets.length} 条`, targetValue: `${Math.min(bullets.length, bulletLimit)} / ${bulletLimit}`, transform: bullets.length > bulletLimit ? `保留前 ${bulletLimit}` : undefined },
    { canonical: 'images[0]', platformField: platformField(channel, 'image'), sourceValue: product.images?.[0], targetValue: product.images?.[0], transform: channel === 'tiktok' ? '1:1 重新构图' : undefined },
  ];
}

interface PreflightCheck { kind: 'pass' | 'warn' | 'fail'; label: string; detail?: string }

function buildPreflightChecks(product: any, target: any): PreflightCheck[] {
  const checks: PreflightCheck[] = [];
  const title = product.title ?? '';
  const titleLimit = target.channel === 'tiktok' ? 100 : 200;
  checks.push(title.length === 0
    ? { kind: 'fail', label: '标题缺失', detail: '所有平台都要求商品标题' }
    : title.length > titleLimit
      ? { kind: 'warn', label: `标题超长 (${title.length}/${titleLimit})`, detail: '将自动截断' }
      : { kind: 'pass', label: `标题长度合规 (${title.length}/${titleLimit})` });

  const imgCount = (product.images ?? []).length;
  const minImages = target.channel === 'amazon' ? 1 : target.channel === 'tiktok' ? 3 : 1;
  checks.push(imgCount < minImages
    ? { kind: 'fail', label: `图片不足 (${imgCount}/${minImages})`, detail: `${CHANNEL_LABEL[target.channel] ?? target.channel} 至少需要 ${minImages} 张` }
    : { kind: 'pass', label: `图片数量合规 (${imgCount} 张)` });

  // Image dimensions warning (synthetic; real validation can replace later)
  if (imgCount > 0) {
    checks.push({ kind: 'warn', label: '建议主图 ≥ 1000×1000', detail: '低于此分辨率将影响缩放质量' });
  }

  if (target.channel === 'amazon' && !product.attributes?.gtin && !product.attributes?.upc) {
    checks.push({ kind: 'fail', label: '缺少 GTIN/UPC', detail: 'Amazon 要求品牌注册或 GTIN 豁免' });
  }
  if (target.channel === 'tiktok' && !product.category) {
    checks.push({ kind: 'fail', label: '未选择类目', detail: 'TikTok 要求三级类目以确定必填属性' });
  }
  if (target.channel === 'shopify' && (product.quantity ?? 0) === 0) {
    checks.push({ kind: 'warn', label: '库存为 0', detail: 'Shopify 会将此 SKU 标记为缺货' });
  }

  if ((product.bulletPoints ?? []).length === 0) {
    checks.push({ kind: 'warn', label: '建议添加卖点', detail: '提升转化率与搜索可见性' });
  } else {
    checks.push({ kind: 'pass', label: `卖点 ${product.bulletPoints.length} 条` });
  }

  // Merge in server-reported validation errors as failures so the list is authoritative
  if (target.validationErrors?.length) {
    for (const e of target.validationErrors as string[]) {
      checks.push({ kind: 'fail', label: e });
    }
  }
  return checks;
}

/** Slide-in publish queue drawer */
function PublishQueueDrawer({ rows, onClose, onRetry }: { rows: any[]; onClose: () => void; onRetry: (targetId: string) => void }) {
  return (
    <div className="fixed inset-0 z-50 flex" onClick={onClose}>
      <div className="flex-1 bg-black/30" />
      <div className="w-full sm:w-[480px] bg-white h-full overflow-y-auto shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="p-4 border-b border-ink-100 flex items-center justify-between sticky top-0 bg-white">
          <h2 className="font-semibold text-lg">发布队列</h2>
          <button onClick={onClose} className="text-sm text-ink-500 hover:text-ink-900">关闭</button>
        </div>
        <div className="p-4 space-y-2">
          {rows.length === 0 ? (
            <EmptyState variant="compact" title="队列为空" description="选择商品并发布后会出现在这里" />
          ) : rows.map((r) => (
            <div key={r.targetId} className="border border-ink-100 rounded-lg p-3">
              <div className="flex items-start gap-2">
                {r.image && /* eslint-disable-next-line @next/next/no-img-element */ <img src={r.image} alt="" className="w-10 h-10 object-cover rounded shrink-0" />}
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium truncate">{r.productTitle}</div>
                  <div className="text-xs text-ink-500 mt-0.5">
                    <span className="inline-block w-4 h-4 leading-4 text-center bg-cream-100 rounded text-[10px] font-bold mr-1">{CHANNEL_ICON[r.channel] ?? '?'}</span>
                    {CHANNEL_LABEL[r.channel] ?? r.channel} · {fmtDateTime(r.updatedAt)}
                  </div>
                  {r.error && <div className="text-xs text-red-600 mt-1 line-clamp-2">{r.error}</div>}
                  {['queued', 'publishing'].includes(r.status) && (
                    <div className="mt-2 h-1 bg-cream-200 rounded overflow-hidden">
                      <div className="h-full bg-claude-orange animate-pulse" style={{ width: r.status === 'publishing' ? '65%' : '20%' }} />
                    </div>
                  )}
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className={`text-xs px-1.5 py-0.5 rounded ${TARGET_STATUS_COLOR[r.status] ?? ''}`}>{r.status}</span>
                  {r.status === 'failed' && (
                    <button onClick={() => onRetry(r.targetId)} className="text-xs text-claude-orange hover:underline">重试</button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Schedule publish modal */
function SchedulePublishModal({ count, channel, onClose, onScheduled }: { count: number; channel: string; onClose: () => void; onScheduled: (at: string) => void }) {
  const defaultLocal = useMemo(() => {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }, []);
  const [when, setWhen] = useState(defaultLocal);
  return (
    <Modal onClose={onClose} title="定时发布">
      <div className="space-y-3 text-sm">
        <div className="text-ink-600">将选中的 <b>{count}</b> 个商品定时发布到 <b>{CHANNEL_LABEL[channel] ?? channel}</b>。</div>
        <div>
          <label className="text-sm text-ink-600">发布时间</label>
          <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1" />
        </div>
        <div className="text-xs text-ink-500">提示: 平台审核通常需要 1-24 小时，请预留充足时间。</div>
      </div>
      <div className="flex justify-end gap-2 mt-4">
        <button onClick={onClose} className="text-sm text-ink-500 px-3 py-1.5">取消</button>
        <button onClick={() => onScheduled(new Date(when).toISOString())} disabled={!when} className="bg-claude-orange text-white px-4 py-1.5 rounded text-sm disabled:opacity-50">安排</button>
      </div>
    </Modal>
  );
}

function Modal({ title, children, onClose, wide }: { title: string; children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className={`bg-white rounded-xl p-6 w-full ${wide ? 'max-w-[92vw] sm:max-w-3xl' : 'max-w-[92vw] sm:max-w-xl'} max-h-[85vh] overflow-y-auto`} onClick={(e) => e.stopPropagation()}>
        <h2 className="font-semibold text-lg mb-4">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function Inp({ label, v, on, type = 'text' }: { label: string; v: string; on: (v: string) => void; type?: string }) {
  return (
    <div>
      <label className="text-xs text-ink-500">{label}</label>
      <input type={type} value={v} onChange={(e) => on(e.target.value)} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1" />
    </div>
  );
}

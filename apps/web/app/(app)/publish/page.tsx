'use client';

import { useCallback, useEffect, useState } from 'react';
import { publishApi, fmtCents, fmtDateTime, type PublishChannelCapability } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { friendlyError } from '@/lib/error-message';
import { EmptyState, EmptyInbox } from '@/components/ui/empty-state';

const CHANNEL_LABEL: Record<string, string> = { amazon: 'Amazon', shopify: 'Shopify', tiktok: 'TikTok Shop' };
const STATUS_LABEL: Record<string, string> = { draft: '待提交', queued: '历史待处理', publishing: '历史待处理', published: '历史记录，待核实', failed: '需处理', validating: '校验中', partial: '需核实' };

function downloadJson(name: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function PublishPage() {
  const [products, setProducts] = useState<any[]>([]);
  const [capabilities, setCapabilities] = useState<PublishChannelCapability[]>([]);
  const [creating, setCreating] = useState(false);
  const [active, setActive] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkChannel, setBulkChannel] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [items, catalog] = await Promise.all([publishApi.listProducts(), publishApi.channels()]);
      setProducts(items);
      setCapabilities(catalog.channels);
      setError('');
    } catch (cause) { setError(friendlyError(cause)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const channels = capabilities.map((item) => item.channel);
  const visibleProducts = tab === 'all' ? products : products.filter((product) => product.targets?.some((target: any) => target.channel === tab));

  async function exportSelected() {
    if (!bulkChannel || selected.size === 0) return;
    setBulkBusy(true);
    const exports: unknown[] = [];
    const failures: Array<{ productId: string; error: string }> = [];
    try {
      for (const productId of selected) {
        try {
          const product = products.find((item) => item.id === productId);
          const target = product?.targets?.find((item: any) => item.channel === bulkChannel)
            ?? await publishApi.addTarget(productId, bulkChannel);
          exports.push({ productId, sku: product?.sku, ...await publishApi.exportTarget(target.id) });
        } catch (cause) { failures.push({ productId, error: friendlyError(cause) }); }
      }
      downloadJson(`channel-${bulkChannel}-export.json`, { schemaVersion: 1, channel: bulkChannel, externallyPublished: false, exports, failures });
      if (failures.length) toast.error(`${exports.length} 个已导出，${failures.length} 个校验失败；失败原因见导出文件或单项校验`);
      else toast.success(`已导出 ${exports.length} 个商品的渠道资料；未提交至店铺`);
      await load();
    } finally { setBulkBusy(false); }
  }

  return (
    <main className="p-4 sm:p-6 max-w-6xl mx-auto space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div><h1 className="text-2xl font-semibold">渠道交付</h1><p className="text-sm text-ink-600 mt-1">商品资料 → 本地格式校验 → 预览 → 导出</p></div>
        <button onClick={() => setCreating(true)} className="bg-claude-orange text-white px-4 py-2 rounded-md text-sm shrink-0">+ 新建商品</button>
      </div>
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <p className="font-medium">真实店铺发布尚未接通</p>
        <p className="mt-1">此处可校验和导出渠道 JSON，不会创建外部商品。导出资料仍需按平台最新规则、类目要求及店铺权限审核后提交。</p>
      </div>
      <div className="grid sm:grid-cols-3 gap-3">
        {capabilities.map((item) => <div key={item.channel} className="rounded-lg border border-ink-100 p-3">
          <div className="flex items-center justify-between gap-2"><span className="font-medium text-sm">{CHANNEL_LABEL[item.channel] ?? item.channel}</span><span className="text-xs text-amber-700">{item.publishingAvailable ? '可发布' : '仅校验 / 导出'}</span></div>
          <p className="text-xs text-ink-500 mt-2">{item.reason}</p>
        </div>)}
      </div>
      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">加载失败：{error} <button onClick={() => void load()} className="underline ml-2">重试</button></div>}
      <div className="flex gap-2 border-b border-ink-100 overflow-auto">
        {['all', ...channels].map((channel) => <button key={channel} onClick={() => setTab(channel)} className={`px-3 py-2 text-sm border-b-2 whitespace-nowrap ${tab === channel ? 'border-claude-orange text-claude-orange' : 'border-transparent text-ink-600'}`}>{channel === 'all' ? '全部商品' : CHANNEL_LABEL[channel] ?? channel}</button>)}
      </div>
      {selected.size > 0 && <div className="flex flex-wrap gap-3 items-center rounded-lg border border-ink-100 bg-cream-50 p-3 text-sm">
        <span>已选 {selected.size} 个商品</span>
        <select aria-label="批量导出渠道" value={bulkChannel} onChange={(event) => setBulkChannel(event.target.value)} className="border border-ink-200 rounded px-2 py-1 bg-white"><option value="">选择渠道…</option>{channels.map((channel) => <option key={channel} value={channel}>{CHANNEL_LABEL[channel] ?? channel}</option>)}</select>
        <button onClick={() => void exportSelected()} disabled={!bulkChannel || bulkBusy} className="bg-claude-orange text-white px-3 py-1.5 rounded disabled:opacity-50">{bulkBusy ? '校验并导出中…' : '校验并导出 JSON'}</button>
        <button onClick={() => setSelected(new Set())} disabled={bulkBusy} className="text-ink-500">取消选择</button>
      </div>}
      {loading ? <p className="text-sm text-ink-500">加载商品资料…</p> : visibleProducts.length === 0 ? <EmptyState variant="card" icon={<EmptyInbox />} title="暂无商品资料" description="创建标准化商品，查看各渠道格式并导出交付资料。" action={{ label: '创建商品', onClick: () => setCreating(true) }} /> : <div className="space-y-3">
        {visibleProducts.map((product) => <div key={product.id} className="border border-ink-100 rounded-xl p-4 flex items-start gap-3">
          <input aria-label={`选择 ${product.title}`} type="checkbox" checked={selected.has(product.id)} disabled={bulkBusy} onChange={() => setSelected((previous) => { const next = new Set(previous); next.has(product.id) ? next.delete(product.id) : next.add(product.id); return next; })} className="mt-1 accent-claude-orange" />
          <div className="flex-1 min-w-0"><div className="font-medium">{product.title}</div><div className="text-xs text-ink-500 mt-1">{product.sku} · {fmtCents(product.priceCents, product.currency)} · 库存 {product.quantity}</div><div className="flex flex-wrap gap-2 mt-2">{product.targets?.map((target: any) => <span key={target.id} className="text-xs rounded bg-cream-100 px-2 py-1 text-ink-600">{CHANNEL_LABEL[target.channel] ?? target.channel} · {target.legacyStatus ? '历史记录待核实' : STATUS_LABEL[target.status] ?? target.status}</span>)}</div></div>
          <button onClick={() => setActive(product)} className="border border-ink-200 px-3 py-1.5 rounded text-sm shrink-0">查看交付</button>
        </div>)}
      </div>}
      {creating && <CreateProductModal onClose={() => setCreating(false)} onCreated={() => { setCreating(false); void load(); }} />}
      {active && <ManageDeliveryModal product={active} capabilities={capabilities} onClose={() => { setActive(null); void load(); }} />}
    </main>
  );
}

function ManageDeliveryModal({ product, capabilities, onClose }: { product: any; capabilities: PublishChannelCapability[]; onClose: () => void }) {
  const [current, setCurrent] = useState(product);
  const [busy, setBusy] = useState('');
  const [tab, setTab] = useState(product.targets?.[0]?.channel ?? '');
  const target = current.targets?.find((item: any) => item.channel === tab);
  const capability = capabilities.find((item) => item.channel === tab);

  async function act(id: string, action: 'validate' | 'export') {
    setBusy(id);
    try {
      if (action === 'export') {
        const result = await publishApi.exportTarget(id);
        downloadJson(`${tab}-channel-export.json`, { schemaVersion: 1, sku: current.sku, ...result });
        toast.success('已导出渠道资料，未提交至店铺');
      } else {
        const result = await publishApi.validateTarget(id);
        result.ok ? toast.success('本地格式校验通过；不代表平台审核通过') : toast.error(result.errors.join('；'));
      }
      setCurrent(await publishApi.getProduct(current.id));
    } catch (cause) { toast.error(friendlyError(cause)); }
    finally { setBusy(''); }
  }

  async function add(channel: string) {
    setBusy(channel);
    try { await publishApi.addTarget(current.id, channel); setCurrent(await publishApi.getProduct(current.id)); setTab(channel); }
    catch (cause) { toast.error(friendlyError(cause)); }
    finally { setBusy(''); }
  }

  return <Modal title={`渠道交付 · ${current.title}`} onClose={onClose}>
    <div className="flex flex-wrap gap-2 mb-4">{capabilities.map((item) => {
      const exists = current.targets?.some((row: any) => row.channel === item.channel);
      return <button key={item.channel} onClick={() => exists ? setTab(item.channel) : void add(item.channel)} disabled={!!busy} className={`text-sm rounded border px-3 py-1.5 ${tab === item.channel ? 'border-claude-orange text-claude-orange' : 'border-ink-200'}`}>{exists ? '' : '+ '}{CHANNEL_LABEL[item.channel] ?? item.channel}</button>;
    })}</div>
    {!target ? <p className="text-sm text-ink-500 py-6">选择一个渠道以添加本地交付目标。</p> : <div className="space-y-4">
      <p className="text-xs text-amber-800 bg-amber-50 rounded p-3">{capability?.reason ?? '该渠道暂未接通真实发布。'}</p>
      <div className="flex flex-wrap gap-2 items-center"><span className="text-xs text-ink-500 mr-auto">{STATUS_LABEL[target.status] ?? target.status} · {fmtDateTime(target.updatedAt)}</span><button onClick={() => void act(target.id, 'validate')} disabled={!!busy} className="text-sm border border-ink-200 px-3 py-1.5 rounded disabled:opacity-50">本地格式校验</button><button onClick={() => void act(target.id, 'export')} disabled={!!busy || !capability?.exportAvailable} className="text-sm bg-claude-orange text-white px-3 py-1.5 rounded disabled:opacity-50">{busy ? '处理中…' : '校验并导出 JSON'}</button></div>
      {target.validationErrors?.length > 0 && <div className="border border-amber-200 rounded-lg p-3 text-xs space-y-1">{target.validationErrors.map((message: string, index: number) => <p key={index}>{message.startsWith('warning: ') ? `提示：${message.slice(9)}` : message}</p>)}</div>}
      {target.publishError && <p role="alert" className="text-xs text-red-700 bg-red-50 rounded p-3">{target.publishError}</p>}
      <div><h3 className="text-sm font-medium mb-2">服务端生成的渠道 JSON 预览</h3>{target.channelPayload ? <pre className="text-xs bg-cream-50 border border-ink-100 rounded-lg p-3 max-h-80 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(target.channelPayload, null, 2)}</pre> : <p className="text-xs text-ink-500">运行本地格式校验后生成；未通过校验时不生成交付资料。</p>}</div>
    </div>}
  </Modal>;
}

function CreateProductModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [form, setForm] = useState({ sku: '', title: '', description: '', price: '', quantity: '0', brand: '', category: 'electronics', bullets: '', images: '', color: '', size: '' });
  const [busy, setBusy] = useState(false);
  const input = (key: keyof typeof form, label: string, type = 'text') => <label className="text-xs text-ink-500 block">{label}<input type={type} step={key === 'price' ? '0.01' : undefined} min={type === 'number' ? 0 : undefined} value={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1 text-ink-900" /></label>;
  async function create(event: React.FormEvent) {
    event.preventDefault();
    const priceCents = Math.round(Number(form.price) * 100);
    const quantity = Number(form.quantity);
    if (!Number.isSafeInteger(priceCents) || priceCents <= 0 || !Number.isSafeInteger(quantity) || quantity < 0) { toast.error('请填写大于 0 的价格和非负整数库存'); return; }
    setBusy(true);
    try {
      await publishApi.createProduct({ sku: form.sku.trim(), title: form.title.trim(), description: form.description.trim(), priceCents, quantity, brand: form.brand.trim(), category: form.category, bulletPoints: form.bullets.split('\n').map((item) => item.trim()).filter(Boolean), images: form.images.split('\n').map((item) => item.trim()).filter(Boolean), attributes: { color: form.color || undefined, size: form.size || undefined } });
      onCreated();
    } catch (cause) { toast.error(friendlyError(cause)); }
    finally { setBusy(false); }
  }
  return <Modal title="新建商品资料" onClose={onClose}><form onSubmit={(event) => void create(event)} className="space-y-3">
    <div className="grid grid-cols-2 gap-3">{input('sku', 'SKU')}{input('brand', '品牌')}</div>{input('title', '标题')}
    <label className="text-xs text-ink-500 block">描述<textarea value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} rows={3} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1 text-ink-900" /></label>
    <div className="grid grid-cols-2 gap-3">{input('price', '价格（USD）', 'number')}{input('quantity', '库存', 'number')}</div>
    <label className="text-xs text-ink-500 block">品类<select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1"><option value="electronics">电子</option><option value="clothing">服装</option><option value="home">家居</option><option value="toys">玩具</option><option value="beauty">美妆</option></select></label>
    <div className="grid grid-cols-2 gap-3">{input('color', '颜色')}{input('size', '尺寸')}</div>
    <label className="text-xs text-ink-500 block">卖点（每行一条）<textarea value={form.bullets} onChange={(event) => setForm({ ...form, bullets: event.target.value })} rows={3} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1 text-ink-900" /></label>
    <label className="text-xs text-ink-500 block">图片 HTTPS URL（每行一个）<textarea value={form.images} onChange={(event) => setForm({ ...form, images: event.target.value })} rows={2} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1 text-ink-900" /></label>
    <div className="flex justify-end gap-3 pt-2"><button type="button" onClick={onClose} disabled={busy} className="text-sm text-ink-500">取消</button><button type="submit" disabled={busy || !form.sku.trim() || !form.title.trim() || !form.description.trim()} className="bg-claude-orange text-white px-4 py-2 rounded text-sm disabled:opacity-50">{busy ? '创建中…' : '创建资料'}</button></div>
  </form></Modal>;
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}><div role="dialog" aria-modal="true" aria-label={title} className="bg-white rounded-xl p-5 w-full max-w-3xl max-h-[85vh] overflow-y-auto" onClick={(event) => event.stopPropagation()}><div className="flex gap-3 justify-between items-start mb-4"><h2 className="font-semibold text-lg">{title}</h2><button onClick={onClose} aria-label="关闭对话框" className="text-sm text-ink-500 shrink-0">关闭</button></div>{children}</div></div>;
}

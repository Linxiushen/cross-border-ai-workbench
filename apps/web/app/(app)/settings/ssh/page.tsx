'use client';

/**
 * SSH 主机管理。登记远程主机（口令/私钥加密存储）后，聊天 AI 的 ssh_run 工具可在其上执行命令
 * （执行前会弹人工确认）。任何接口都不回传密钥。
 */

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type SshHost } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { Button, Card, Field, Input, PageHeader, LoadingRow, EmptyState } from '@/components/ui/primitives';
import { ResponsiveModal, ModalBody, ModalFooter } from '@/components/ui/responsive-modal';

export default function SshSettingsPage() {
  const [hosts, setHosts] = useState<SshHost[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  const [alias, setAlias] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(22);
  const [username, setUsername] = useState('root');
  const [authType, setAuthType] = useState<'password' | 'key'>('password');
  const [secret, setSecret] = useState('');
  const [passphrase, setPassphrase] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setHosts(await api.sshHostsList());
    } catch (e: any) {
      toast.error(`加载失败: ${e?.message ?? e}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const create = useCallback(async () => {
    if (!alias.trim() || !host.trim() || !username.trim() || !secret.trim()) {
      toast.error('请填写别名、主机、用户名和口令/私钥');
      return;
    }
    setSaving(true);
    try {
      await api.sshHostsCreate({
        alias: alias.trim(),
        host: host.trim(),
        port,
        username: username.trim(),
        authType,
        secret,
        passphrase: passphrase.trim() || undefined,
      });
      toast.success('已登记主机');
      setOpen(false);
      setAlias(''); setHost(''); setSecret(''); setPassphrase('');
      await load();
    } catch (e) {
      toast.error(`登记失败: ${e instanceof ApiError ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  }, [alias, host, port, username, authType, secret, passphrase, load]);

  const test = useCallback(async (id: string) => {
    setTestingId(id);
    try {
      const r = await api.sshHostsTest(id);
      if (r.ok) toast.success('连接成功');
      else toast.error(`连接失败：${r.error ?? '未知错误'}`);
    } catch (e) {
      toast.error(`测试失败: ${e instanceof ApiError ? e.message : String(e)}`);
    } finally {
      setTestingId(null);
    }
  }, []);

  const toggle = useCallback(async (h: SshHost) => {
    try {
      await api.sshHostsUpdate(h.id, { enabled: !h.enabled });
      await load();
    } catch (e) {
      toast.error(`更新失败: ${e instanceof ApiError ? e.message : String(e)}`);
    }
  }, [load]);

  const remove = useCallback(async (h: SshHost) => {
    if (!confirm(`删除 SSH 主机 "${h.alias}"？`)) return;
    try {
      await api.sshHostsDelete(h.id);
      toast.success('已删除');
      await load();
    } catch (e) {
      toast.error(`删除失败: ${e instanceof ApiError ? e.message : String(e)}`);
    }
  }, [load]);

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-8 py-8">
      <PageHeader
        eyebrow="SSH"
        title="远程主机"
        subtitle="登记你的服务器（口令/私钥加密存储）。登记后，聊天 AI 可用 ssh_run 在其上执行命令——每次执行前都会弹人工确认。"
        actions={<Button onClick={() => setOpen(true)}>登记主机</Button>}
      />

      <div className="mb-4 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
        ⚠️ 安全：AI 在这些主机上执行的每条命令都需你点击确认后才会真正运行；仅允许公网主机；破坏性操作请谨慎授权。
      </div>

      {loading ? (
        <Card className="p-6"><LoadingRow label="加载主机…" /></Card>
      ) : hosts.length === 0 ? (
        <Card className="p-2">
          <EmptyState
            icon="🖥️"
            title="还没有登记任何主机"
            hint="登记后即可在对话里让 AI 帮你跑命令、看日志、查状态（每条命令需确认）。"
            action={<Button onClick={() => setOpen(true)}>登记主机</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {hosts.map((h) => (
            <Card key={h.id} className="p-4 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="font-serif text-lg text-ink-900">{h.alias}</h3>
                  <span className="text-[11px] px-2 py-0.5 rounded-full border border-cream-400 bg-cream-100 text-ink-600">{h.authType === 'key' ? '私钥' : '口令'}</span>
                  {!h.enabled && <span className="text-[11px] text-ink-400">（已禁用）</span>}
                </div>
                <div className="text-xs text-ink-500 mt-1 font-mono">{h.username}@{h.host}:{h.port}</div>
                {h.lastUsedAt && <div className="text-[11px] text-ink-400 mt-1">最近使用 {new Date(h.lastUsedAt).toLocaleString('zh-CN')}</div>}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <Button size="sm" variant="ghost" loading={testingId === h.id} onClick={() => test(h.id)}>测试</Button>
                <Button size="sm" variant="ghost" onClick={() => toggle(h)}>{h.enabled ? '禁用' : '启用'}</Button>
                <Button size="sm" variant="ghost" onClick={() => remove(h)}>删除</Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <ResponsiveModal open={open} onClose={() => setOpen(false)} title="登记 SSH 主机" maxWidthClass="max-w-lg">
        <ModalBody className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="别名" hint="AI 用它指定主机">
              <Input value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="prod-1" autoFocus />
            </Field>
            <Field label="用户名">
              <Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="root" />
            </Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="主机 (公网)">
              <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="1.2.3.4 或 example.com" />
            </Field>
            <Field label="端口">
              <Input type="number" value={port} onChange={(e) => setPort(Number(e.target.value) || 22)} />
            </Field>
            <Field label="认证方式">
              <select
                value={authType}
                onChange={(e) => setAuthType(e.target.value as 'password' | 'key')}
                className="w-full px-3.5 py-2.5 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-900 focus:outline-none focus:border-claude-500 focus:bg-white"
              >
                <option value="password">口令</option>
                <option value="key">私钥</option>
              </select>
            </Field>
          </div>
          <Field label={authType === 'key' ? '私钥（PEM 内容）' : '口令'} hint="加密存储，不会回传">
            {authType === 'key' ? (
              <textarea
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                spellCheck={false}
                className="w-full h-32 px-3 py-2 font-mono text-xs bg-cream-50 border border-cream-400 rounded-lg focus:outline-none focus:border-claude-500 focus:bg-white"
              />
            ) : (
              <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="••••••••" />
            )}
          </Field>
          {authType === 'key' && (
            <Field label="私钥口令（可选）">
              <Input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} placeholder="若私钥有口令" />
            </Field>
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>取消</Button>
          <Button onClick={create} loading={saving}>登记</Button>
        </ModalFooter>
      </ResponsiveModal>
    </div>
  );
}

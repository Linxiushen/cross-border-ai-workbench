'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { request } from '@/lib/api';
import { useToast } from '@/components/ui/toast';

/**
 * Settings → Branding (self-serve white-label)
 *
 * Rewritten:
 *   - logo upload + favicon upload (data URLs for now; backend stores URL string,
 *     wire to real storage when assets module supports tenant-scoped uploads)
 *   - primary + accent color pickers with live preview pane
 *   - email "From" name, custom domain
 *   - preview pane showing brand bar, login button, email header mock
 *
 * Writes go to PUT /branding-self (tenant-scoped).
 */

interface Branding {
  tenantId: string;
  logo: string | null;
  favicon: string | null;
  primary: string;
  accent: string | null;
  emailFrom: string | null;
  customDomain: string | null;
  brandName: string;
  tagline: string | null;
  defaultLocale: string;
  isDefault?: boolean;
}

export default function BrandingPage() {
  return (
    <Suspense fallback={<Skeleton />}>
      <Branding />
    </Suspense>
  );
}

function Skeleton() {
  return (
    <main className="px-4 sm:px-6 lg:px-10 py-8 lg:py-12 max-w-6xl mx-auto">
      <div className="h-8 w-48 bg-cream-200 rounded animate-pulse mb-3" />
      <div className="h-4 w-96 bg-cream-200 rounded animate-pulse" />
    </main>
  );
}

function Branding() {
  const toast = useToast();
  const [b, setB] = useState<Branding | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const faviconInputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await request<Branding>('/branding-self');
      setB(data);
      setDirty(false);
    } catch (e: any) {
      toast.error(e.message ?? 'load failed');
    }
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  if (!b) {
    return <main className="px-10 py-12 text-ink-400">加载中…</main>;
  }

  const update = (patch: Partial<Branding>) => {
    setB((cur) => (cur ? { ...cur, ...patch } : cur));
    setDirty(true);
  };

  const onUpload = async (file: File, target: 'logo' | 'favicon') => {
    // Try the real asset upload endpoint; if it 404s, fall back to data URL
    // so the preview still works in dev without storage configured.
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('scope', target === 'logo' ? 'branding-logo' : 'branding-favicon');
      const res = await fetch('/api/v1/assets/upload-direct', {
        method: 'POST',
        body: fd,
        headers: {
          Authorization: `Bearer ${localStorage.getItem('neptune.access_token') ?? ''}`,
        },
      });
      if (res.ok) {
        const data = await res.json();
        const url = data.publicUrl ?? data.url ?? data.assetUrl;
        if (url) {
          update({ [target]: url } as any);
          toast.success(target === 'logo' ? 'Logo 已上传' : 'Favicon 已上传');
          return;
        }
      }
      throw new Error('no upload endpoint');
    } catch {
      // Fall back to data URL (works for preview but won't be visible on other devices).
      const reader = new FileReader();
      reader.onload = () => {
        update({ [target]: reader.result as string } as any);
        toast.info(target === 'logo' ? 'Logo 已加载（本地预览）' : 'Favicon 已加载（本地预览）');
      };
      reader.readAsDataURL(file);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const updated = await request<Branding>('/branding-self', {
        method: 'PUT',
        body: JSON.stringify({
          brandName: b.brandName,
          tagline: b.tagline,
          logo: b.logo,
          favicon: b.favicon,
          primary: b.primary,
          accent: b.accent,
          emailFrom: b.emailFrom,
          customDomain: b.customDomain,
        }),
      });
      setB(updated);
      setDirty(false);
      toast.success('已保存品牌设置');
    } catch (e: any) {
      toast.error(e.message ?? 'save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="px-4 sm:px-6 lg:px-10 py-8 lg:py-12 max-w-6xl mx-auto">
      <header className="mb-8">
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 font-semibold">品牌定制</h1>
        <p className="text-ink-500 mt-2 text-sm max-w-2xl">
          自助配置你的品牌：logo、配色、邮件签名、自定义域名。配置后，登录页、邮件、API 文档都会显示你的品牌。
        </p>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        {/* Form column */}
        <div className="lg:col-span-3 space-y-5">
          <Section title="标识">
            <Field label="品牌名" hint="显示在 logo 旁、邮件标题、浏览器 tab">
              <input value={b.brandName} onChange={(e) => update({ brandName: e.target.value })} className={inp} />
            </Field>
            <Field label="标语">
              <input value={b.tagline ?? ''} onChange={(e) => update({ tagline: e.target.value })} className={inp} />
            </Field>

            <div className="grid grid-cols-2 gap-4">
              <Field label="Logo" hint="推荐 PNG / SVG · 透明背景">
                <UploadButton
                  current={b.logo}
                  inputRef={logoInputRef}
                  onPick={(f) => onUpload(f, 'logo')}
                  onClear={() => update({ logo: null })}
                  shape="rect"
                />
              </Field>
              <Field label="Favicon" hint="32×32 PNG · 浏览器 tab 图标">
                <UploadButton
                  current={b.favicon}
                  inputRef={faviconInputRef}
                  onPick={(f) => onUpload(f, 'favicon')}
                  onClear={() => update({ favicon: null })}
                  shape="square"
                />
              </Field>
            </div>
          </Section>

          <Section title="配色">
            <div className="grid grid-cols-2 gap-4">
              <ColorField
                label="主色"
                hint="按钮、链接、强调色"
                value={b.primary}
                onChange={(v) => update({ primary: v })}
              />
              <ColorField
                label="辅助色"
                hint="次要 CTA、tag、图表"
                value={b.accent ?? '#A88B6A'}
                onChange={(v) => update({ accent: v })}
                optional
                onClear={() => update({ accent: null })}
              />
            </div>
          </Section>

          <Section title="邮件 & 域名">
            <Field label="邮件发件人姓名" hint='出现在 "From:" 中，例如 "Acme Notifications"'>
              <input
                value={b.emailFrom ?? ''}
                onChange={(e) => update({ emailFrom: e.target.value })}
                placeholder="Acme Notifications"
                className={inp}
              />
            </Field>
            <Field
              label="自定义域名"
              hint="把 host 反查到本租户。需先做 DNS CNAME → app.neptune.ai；TLS 证书自动签发。"
            >
              <input
                value={b.customDomain ?? ''}
                onChange={(e) => update({ customDomain: e.target.value })}
                placeholder="app.acme.com"
                className={inp}
              />
            </Field>
          </Section>

          <div className="flex items-center gap-3 pt-2">
            <button
              onClick={save}
              disabled={saving || !dirty}
              className="px-5 py-2 bg-claude-orange hover:bg-claude-orange/90 text-white rounded-lg text-sm font-medium disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {saving ? '保存中…' : '保存修改'}
            </button>
            {dirty && <span className="text-xs text-amber-700">有未保存的修改</span>}
            {!dirty && !b.isDefault && <span className="text-xs text-ink-400">所有修改都已保存</span>}
          </div>
        </div>

        {/* Preview column */}
        <aside className="lg:col-span-2 lg:sticky lg:top-6 self-start">
          <div className="text-xs font-medium text-ink-500 mb-2 uppercase tracking-wide">实时预览</div>
          <PreviewPane b={b} />
        </aside>
      </div>
    </main>
  );
}

function PreviewPane({ b }: { b: Branding }) {
  const primary = b.primary || '#0F8F6F';
  const accent = b.accent || primary;

  return (
    <div className="space-y-4">
      {/* App bar mock */}
      <div className="rounded-xl border border-cream-400 bg-white overflow-hidden">
        <div className="px-4 py-3 border-b border-cream-300 flex items-center gap-2 bg-cream-50">
          <LogoOrFallback b={b} primary={primary} size={20} />
          <span className="font-serif text-base text-ink-900">{b.brandName}</span>
          <div className="ml-auto flex items-center gap-2">
            <button className="text-xs px-3 py-1.5 rounded-lg text-white font-medium" style={{ background: primary }}>
              升级
            </button>
            <div className="w-7 h-7 rounded-full bg-cream-300" />
          </div>
        </div>
        <div className="p-4">
          <div className="text-sm text-ink-700 mb-3">仪表盘</div>
          <div className="grid grid-cols-3 gap-2 mb-3">
            <div className="h-12 rounded-lg" style={{ background: primary + '22' }} />
            <div className="h-12 rounded-lg" style={{ background: accent + '22' }} />
            <div className="h-12 rounded-lg bg-cream-200" />
          </div>
          <div className="flex gap-2">
            <button className="text-xs px-3 py-1.5 rounded-lg text-white" style={{ background: primary }}>
              主操作
            </button>
            <button className="text-xs px-3 py-1.5 rounded-lg border" style={{ borderColor: accent, color: accent }}>
              次操作
            </button>
          </div>
        </div>
      </div>

      {/* Email mock */}
      <div className="rounded-xl border border-cream-400 bg-white overflow-hidden">
        <div className="px-4 py-3 bg-cream-50 border-b border-cream-300">
          <div className="text-[11px] text-ink-500">From:</div>
          <div className="text-xs text-ink-800">
            {(b.emailFrom ?? b.brandName) || 'No-Reply'} &lt;noreply@{b.customDomain ?? 'neptune.ai'}&gt;
          </div>
        </div>
        <div className="p-4">
          <div className="flex items-center gap-2 mb-3">
            <LogoOrFallback b={b} primary={primary} size={18} />
            <span className="font-serif text-sm text-ink-900">{b.brandName}</span>
          </div>
          <div className="text-xs text-ink-700 mb-3">
            欢迎使用 {b.brandName}！点下面的按钮完成注册：
          </div>
          <button className="text-xs px-4 py-1.5 rounded-lg text-white font-medium" style={{ background: primary }}>
            确认邮箱
          </button>
          {b.tagline && <div className="mt-4 text-[10px] text-ink-400 italic">{b.tagline}</div>}
        </div>
      </div>

      {/* Browser tab mock */}
      <div className="flex items-center gap-2 px-3 py-1.5 bg-cream-200 rounded-t-lg w-fit max-w-full">
        {b.favicon ? (
          <img src={b.favicon} alt="" className="w-4 h-4 rounded" />
        ) : (
          <div className="w-4 h-4 rounded-sm" style={{ background: primary }} />
        )}
        <span className="text-xs text-ink-700 truncate max-w-[200px]">{b.brandName} · {b.customDomain ?? 'neptune.ai'}</span>
      </div>
    </div>
  );
}

function LogoOrFallback({ b, primary, size }: { b: Branding; primary: string; size: number }) {
  if (b.logo) {
    return <img src={b.logo} alt="" style={{ width: size, height: size }} className="rounded" />;
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="9" stroke={primary} strokeWidth="1.5" />
      <path d="M5 11.5C8 9 10 9 12 11.5C14 14 16 14 19 11.5" stroke={primary} strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="12" cy="12" r="1.4" fill={primary} />
    </svg>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-white rounded-2xl border border-cream-400 p-5 space-y-4">
      <h2 className="text-sm font-semibold text-ink-800">{title}</h2>
      {children}
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-sm font-medium text-ink-700 mb-1">{label}</label>
      {hint && <div className="text-[11px] text-ink-400 mb-1.5">{hint}</div>}
      {children}
    </div>
  );
}

function ColorField({
  label,
  hint,
  value,
  onChange,
  optional,
  onClear,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  optional?: boolean;
  onClear?: () => void;
}) {
  return (
    <Field label={label} hint={hint}>
      <div className="flex gap-2 items-center">
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-12 h-10 border border-cream-400 rounded cursor-pointer shrink-0"
        />
        <input
          value={value}
          onChange={(e) => {
            const v = e.target.value;
            if (/^#[0-9a-fA-F]{0,6}$/.test(v)) onChange(v);
          }}
          className={`${inp} font-mono`}
        />
        {optional && onClear && (
          <button onClick={onClear} className="text-xs text-ink-400 hover:text-ink-700 shrink-0">
            清除
          </button>
        )}
      </div>
    </Field>
  );
}

function UploadButton({
  current,
  inputRef,
  onPick,
  onClear,
  shape,
}: {
  current: string | null;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onPick: (f: File) => void;
  onClear: () => void;
  shape: 'rect' | 'square';
}) {
  return (
    <div className="flex items-center gap-3">
      <div
        className={`${shape === 'square' ? 'w-12 h-12' : 'w-20 h-12'} rounded-lg border border-cream-400 bg-cream-50 flex items-center justify-center overflow-hidden shrink-0`}
      >
        {current ? (
          <img src={current} alt="" className="max-w-full max-h-full object-contain" />
        ) : (
          <span className="text-[11px] text-ink-400">空</span>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <button
          onClick={() => inputRef.current?.click()}
          className="px-3 py-1.5 text-xs bg-cream-200 hover:bg-cream-300 text-ink-800 rounded-lg font-medium"
        >
          {current ? '换一张' : '上传'}
        </button>
        {current && (
          <button onClick={onClear} className="text-[11px] text-ink-500 hover:text-red-600">
            移除
          </button>
        )}
        <input
          // @types/react v18 still types element refs as RefObject<T> (non-null),
          // while we keep the more accurate RefObject<T | null> on the prop so
          // useRef<T | null>(null) typechecks at the call site. The runtime
          // behaviour is identical; cast just appeases the prop checker.
          ref={inputRef as React.RefObject<HTMLInputElement>}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onPick(f);
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );
}

const inp =
  'w-full px-3 py-2 bg-cream-50 border border-cream-400 rounded-lg text-sm focus:outline-none focus:border-claude-orange';

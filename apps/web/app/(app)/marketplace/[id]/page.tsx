'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { PageHeader, Chip, LoadingRow, EmptyState, Button } from '@/components/ui/primitives';

interface ListingDetail {
  id: string;
  listingType: 'workflow' | 'prompt' | 'custom_mcp';
  srcTenantId: string;
  srcResourceId: string;
  name: string;
  description: string;
  tags: string[];
  icon: string | null;
  authorName: string | null;
  status: string;
  installs: number;
  publishedAt: string | null;
  installedByCaller: boolean;
  isOwnedByCaller: boolean;
}

function ListingDetailInner() {
  const t = useTranslations('marketplace');
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = params?.id;

  const [data, setData] = useState<ListingDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [unpublishing, setUnpublishing] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!id) return;
      setLoading(true);
      setError(null);
      try {
        const token = getToken();
        const res = await fetch(`/api/v1/marketplace/${id}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const j = (await res.json()) as ListingDetail;
        setData(j);
      } catch (e: any) {
        if (e?.name !== 'AbortError') setError(e?.message ?? 'load failed');
      } finally {
        setLoading(false);
      }
    },
    [id],
  );

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal);
    return () => ctrl.abort();
  }, [load]);

  const install = useCallback(async () => {
    if (!id || !data) return;
    setInstalling(true);
    try {
      const token = getToken();
      const res = await fetch(`/api/v1/marketplace/${id}/install`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(body?.detail || body?.message || t('installFailed'));
        return;
      }
      toast.success(t('installed'));
      // Best-effort: jump straight to the installed resource so it doesn't feel
      // like the click went nowhere.
      const newId = (body as { installedResourceId?: string })?.installedResourceId;
      if (newId) {
        if (data.listingType === 'workflow') router.push('/workflows');
        else if (data.listingType === 'prompt') router.push('/prompt-lab');
        else router.push('/tool-catalog/custom');
        return;
      }
      load();
    } catch (e: any) {
      toast.error(e?.message ?? t('installFailed'));
    } finally {
      setInstalling(false);
    }
  }, [id, data, t, router, load]);

  const unpublish = useCallback(async () => {
    if (!id) return;
    setUnpublishing(true);
    try {
      const token = getToken();
      const res = await fetch(`/api/v1/marketplace/${id}/unpublish`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.error(body?.detail || body?.message || t('unpublishFailed'));
        return;
      }
      toast.success(t('unpublished'));
      router.push('/marketplace');
    } catch (e: any) {
      toast.error(e?.message ?? t('unpublishFailed'));
    } finally {
      setUnpublishing(false);
    }
  }, [id, t, router]);

  if (loading && !data) return <LoadingRow label={t('loading')} />;
  if (error || !data) {
    return (
      <main className="px-6 sm:px-10 py-12 max-w-3xl mx-auto">
        <EmptyState
          icon="⚠"
          title={t('notFoundTitle')}
          hint={error ?? t('notFoundHint')}
          action={
            <Link href="/marketplace">
              <Button variant="secondary" size="sm">
                {t('backToList')}
              </Button>
            </Link>
          }
        />
      </main>
    );
  }

  return (
    <main className="px-6 sm:px-10 py-12 max-w-3xl mx-auto">
      <Link
        href="/marketplace"
        className="text-xs text-ink-500 hover:text-ink-800 inline-flex items-center gap-1 mb-4"
      >
        ← {t('backToList')}
      </Link>

      <PageHeader
        eyebrow={typeLabel(data.listingType, t)}
        title={data.name}
        subtitle={data.description || t('noDescription')}
      />

      <div className="mb-8 flex items-center gap-3 flex-wrap text-xs text-ink-500">
        <span>
          {t('authoredBy')}: <strong className="text-ink-800">{data.authorName ?? t('anonymousAuthor')}</strong>
        </span>
        <span>·</span>
        <span className="tabular-nums">
          {data.installs} {t('installsSuffix')}
        </span>
        {data.publishedAt && (
          <>
            <span>·</span>
            <span>
              {t('publishedOn')}: {new Date(data.publishedAt).toLocaleDateString()}
            </span>
          </>
        )}
        {data.status !== 'published' && <Chip tone="warn">{data.status}</Chip>}
      </div>

      {data.tags.length > 0 && (
        <div className="mb-8 flex flex-wrap items-center gap-1.5">
          {data.tags.map((tg) => (
            <span
              key={tg}
              className="text-[11px] uppercase tracking-wider text-ink-600 bg-cream-100 px-2 py-1 rounded"
            >
              #{tg}
            </span>
          ))}
        </div>
      )}

      <div className="bg-white border border-cream-400 rounded-xl p-6 shadow-soft mb-6">
        <h3 className="text-xs font-medium uppercase tracking-wider text-ink-500 mb-3">
          {t('whatYouGet')}
        </h3>
        <p className="text-sm text-ink-700 leading-relaxed">
          {capabilityCopy(data.listingType, t)}
        </p>
      </div>

      <div className="flex items-center gap-3 flex-wrap">
        {data.isOwnedByCaller ? (
          <>
            <Chip tone="success">{t('ownedByYou')}</Chip>
            {data.status === 'published' && (
              <Button variant="secondary" size="sm" loading={unpublishing} onClick={unpublish}>
                {t('unpublish')}
              </Button>
            )}
          </>
        ) : data.installedByCaller ? (
          <>
            <Chip tone="success">{t('alreadyInstalled')}</Chip>
            <Link href={destinationHref(data.listingType)}>
              <Button variant="secondary" size="sm">
                {t('openInstalled')}
              </Button>
            </Link>
          </>
        ) : (
          <Button loading={installing} onClick={install}>
            {t('installCta')}
          </Button>
        )}
      </div>
    </main>
  );
}

export default function MarketplaceDetailPage() {
  return (
    <Suspense fallback={<LoadingRow label="Loading…" />}>
      <ListingDetailInner />
    </Suspense>
  );
}

function typeLabel(t: 'workflow' | 'prompt' | 'custom_mcp', tr: (k: string) => string) {
  switch (t) {
    case 'workflow':
      return tr('tabWorkflow');
    case 'prompt':
      return tr('tabPrompt');
    case 'custom_mcp':
      return tr('tabCustomMcp');
  }
}

function capabilityCopy(
  t: 'workflow' | 'prompt' | 'custom_mcp',
  tr: (k: string) => string,
) {
  switch (t) {
    case 'workflow':
      return tr('capWorkflow');
    case 'prompt':
      return tr('capPrompt');
    case 'custom_mcp':
      return tr('capCustomMcp');
  }
}

function destinationHref(t: 'workflow' | 'prompt' | 'custom_mcp') {
  switch (t) {
    case 'workflow':
      return '/workflows';
    case 'prompt':
      return '/prompt-lab';
    case 'custom_mcp':
      return '/tool-catalog/custom';
  }
}

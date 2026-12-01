import { request } from './api';

export type InformationKind = 'feed' | 'video' | 'audio' | 'link';
export interface InformationEntry {
  id: string; title: string; summary: string; url: string; publishedAt: string | null;
  mediaUrl?: string; mediaKind?: 'video' | 'audio';
}
export interface InformationSource {
  id: string; name: string; url: string; kind: InformationKind; enabled: boolean; inOpening: boolean;
  title: string | null; items: InformationEntry[]; lastFetchedAt: string | null; lastError: string | null; refreshing: boolean;
}
export interface InformationDigest {
  items: (InformationEntry & { sourceId: string; sourceName: string; sourceKind: InformationKind; fetchedAt: string | null; stale: boolean })[];
  sourceCount: number; failedSources: number;
}
export interface InformationPreset { name: string; url: string; kind: InformationKind; description: string }
export interface InformationPreview { url: string; title: string; entries: InformationEntry[] }
export interface InformationInput { name?: string; url: string; kind: InformationKind; inOpening?: boolean }
export const informationApi = {
  list: (signal?: AbortSignal) => request<{ sources: InformationSource[]; canManage: boolean; refreshMinutes: number; sourceLimit: number }>('/information/sources', { signal }),
  presets: (signal?: AbortSignal) => request<InformationPreset[]>('/information/presets', { signal }),
  digest: (signal?: AbortSignal) => request<InformationDigest>('/information/digest', { signal }),
  preview: (body: Pick<InformationInput, 'url' | 'kind'>, signal?: AbortSignal) => request<InformationPreview>('/information/preview', { method: 'POST', body: JSON.stringify(body), signal }),
  create: (body: InformationInput) => request<InformationSource>('/information/sources', { method: 'POST', body: JSON.stringify(body) }),
  update: (id: string, body: Partial<Pick<InformationSource, 'name' | 'enabled' | 'inOpening'>>) => request<InformationSource>(`/information/sources/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
  remove: (id: string) => request<{ deleted: boolean }>(`/information/sources/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  refresh: (id: string) => request<InformationSource>(`/information/sources/${encodeURIComponent(id)}/refresh`, { method: 'POST' }),
};

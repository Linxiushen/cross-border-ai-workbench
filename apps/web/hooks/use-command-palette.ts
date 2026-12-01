'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

/**
 * Recent-entity tracker stored in localStorage. Other parts of the app can
 * call `pushRecent('draft', { id, label, href })` to surface a draft in
 * the Cmd+K palette without round-tripping to the API.
 */
export type RecentKind = 'draft' | 'keyword' | 'asin';

export interface RecentItem {
  kind: RecentKind;
  id: string;
  label: string;
  href: string;
  /** epoch ms */
  at: number;
}

const STORAGE_KEY = 'lf:recent-entities:v1';
const MAX_PER_KIND = 8;
const PALETTE_OPEN_EVENT = 'lf:command-palette:open';

export function openCommandPalette(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(PALETTE_OPEN_EVENT));
  }
}

function readAll(): RecentItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isRecent) : [];
  } catch {
    return [];
  }
}

function isRecent(x: unknown): x is RecentItem {
  if (!x || typeof x !== 'object') return false;
  const r = x as RecentItem;
  return typeof r.id === 'string' && typeof r.label === 'string' && typeof r.href === 'string' && typeof r.kind === 'string';
}

function writeAll(items: RecentItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    /* quota / private-mode — silently skip */
  }
}

/** Append (or move-to-top) a recent entity. Safe to call from anywhere. */
export function pushRecent(kind: RecentKind, item: Omit<RecentItem, 'kind' | 'at'>): void {
  const all = readAll();
  const without = all.filter((r) => !(r.kind === kind && r.id === item.id));
  const next: RecentItem = { ...item, kind, at: Date.now() };
  const merged = [next, ...without];
  // bound per-kind to keep storage tiny
  const byKind = new Map<RecentKind, RecentItem[]>();
  for (const r of merged) {
    const arr = byKind.get(r.kind) ?? [];
    if (arr.length < MAX_PER_KIND) arr.push(r);
    byKind.set(r.kind, arr);
  }
  const trimmed = ([] as RecentItem[]).concat(...Array.from(byKind.values()));
  writeAll(trimmed);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('lf:recent-entities-changed'));
  }
}

/** Read recent items (latest-first), optionally filtered by kind. */
export function useRecentEntities(kind?: RecentKind): RecentItem[] {
  const [items, setItems] = useState<RecentItem[]>(() => readAll());

  useEffect(() => {
    const refresh = () => setItems(readAll());
    refresh();
    window.addEventListener('lf:recent-entities-changed', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('lf:recent-entities-changed', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  return useMemo(() => {
    const filtered = kind ? items.filter((r) => r.kind === kind) : items;
    return [...filtered].sort((a, b) => b.at - a.at);
  }, [items, kind]);
}

/** Tiny open/close controller for the palette; lifted so '?' / Esc can co-exist. */
export function usePaletteState() {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((v) => !v), []);
  const show = useCallback(() => setOpen(true), []);
  const hide = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const handleOpen = () => setOpen(true);
    window.addEventListener(PALETTE_OPEN_EVENT, handleOpen);
    return () => window.removeEventListener(PALETTE_OPEN_EVENT, handleOpen);
  }, []);

  return { open, show, hide, toggle };
}

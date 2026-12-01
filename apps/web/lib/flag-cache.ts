import { decodeFlagIdentity, type FlagIdentity } from './flag-session';

export type FlagResult = { enabled: boolean; variant: string; reason: string; flagKey: string };
export type FlagMap = Record<string, FlagResult>;

export type FlagScope = {
  cacheKey: string;
  scopeHash: string;
};

export type FlagCachePayload = {
  flags: FlagMap;
  savedAt: number;
};

type ReadStorage = Pick<Storage, 'getItem'>;
type WriteStorage = Pick<Storage, 'setItem'>;

const STORAGE_PREFIX = 'neptune.flags.v2';

async function hashIdentity(identity: FlagIdentity): Promise<string> {
  const input = new TextEncoder().encode(JSON.stringify([identity.tenantId, identity.userId]));
  const digest = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function resolveFlagScope(token: string | null): Promise<FlagScope | null> {
  const identity = decodeFlagIdentity(token);
  if (!identity) return null;
  const scopeHash = await hashIdentity(identity);
  return { cacheKey: `${STORAGE_PREFIX}.${scopeHash}`, scopeHash };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isFlagMap(value: unknown): value is FlagMap {
  if (!isRecord(value)) return false;
  return Object.entries(value).every(([key, candidate]) => {
    if (!isRecord(candidate)) return false;
    if (candidate.enabled !== true && candidate.enabled !== false) return false;
    return candidate.flagKey === key
      && typeof candidate.variant === 'string'
      && typeof candidate.reason === 'string';
  });
}

export function readFlagCache(storage: ReadStorage, scope: FlagScope): FlagCachePayload | null {
  try {
    const raw = storage.getItem(scope.cacheKey);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.scopeHash !== scope.scopeHash) return null;
    if (typeof parsed.savedAt !== 'number' || !Number.isFinite(parsed.savedAt) || parsed.savedAt < 0) return null;
    if (!isFlagMap(parsed.flags)) return null;
    return { flags: parsed.flags, savedAt: parsed.savedAt };
  } catch {
    return null;
  }
}

export function writeFlagCache(storage: WriteStorage, scope: FlagScope, payload: FlagCachePayload) {
  if (!isFlagMap(payload.flags) || !Number.isFinite(payload.savedAt) || payload.savedAt < 0) return;
  try {
    storage.setItem(scope.cacheKey, JSON.stringify({ scopeHash: scope.scopeHash, ...payload }));
  } catch {
    // Cache persistence is best effort (private mode and quotas can reject writes).
  }
}

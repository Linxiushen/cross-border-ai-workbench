import { api, AUTH_CHANGE_EVENT, getToken } from './api';
import {
  isFlagMap,
  readFlagCache,
  resolveFlagScope,
  writeFlagCache,
  type FlagMap,
  type FlagScope,
} from './flag-cache';
import { createFlagRequestGuard, decodeFlagIdentity } from './flag-session';

const ACCESS_TOKEN_KEY = 'neptune.access_token';
const STORAGE_TTL_MS = 5 * 60_000;

export type FlagControllerSnapshot = { flags: FlagMap; loading: boolean };

export type FlagController = {
  refresh: (extraKeys?: string[]) => Promise<void>;
  register: (key: string) => void;
  start: () => void;
  stop: () => void;
};

type FlagSession = {
  cacheScope: FlagScope | null;
  identityKey: string;
  requestScopeKey: string;
};

export function createFlagController(options: {
  initialKeys: string[];
  onSnapshot: (snapshot: FlagControllerSnapshot) => void;
}): FlagController {
  const knownKeys = new Set(options.initialKeys);
  const requestGuard = createFlagRequestGuard();
  let active = false;
  let flags: FlagMap = {};
  let identityKey: string | null | undefined;
  let lazyTimer: ReturnType<typeof setTimeout> | null = null;
  let loading = false;
  let session: FlagSession | null = null;
  let sessionVersion = 0;

  const emit = () => {
    if (active) options.onSnapshot({ flags, loading });
  };

  const synchronizeSession = async (): Promise<FlagSession | null> => {
    const token = getToken();
    const identity = decodeFlagIdentity(token);
    const nextIdentityKey = identity?.identityKey ?? null;
    if (identityKey === nextIdentityKey && (nextIdentityKey === null || session)) return session;

    identityKey = nextIdentityKey;
    const version = ++sessionVersion;
    session = null;
    requestGuard.setScope(null);
    flags = {};
    loading = false;
    emit();
    if (!token || !identity) return null;

    let cacheScope: FlagScope | null = null;
    try {
      cacheScope = await resolveFlagScope(token);
    } catch (error) {
      console.warn('[flags] cache scope unavailable', error);
    }
    if (!active || version !== sessionVersion || identityKey !== nextIdentityKey) return null;

    session = {
      cacheScope,
      identityKey: identity.identityKey,
      requestScopeKey: cacheScope?.scopeHash ?? identity.identityKey,
    };
    requestGuard.setScope(session.requestScopeKey);
    const cached = cacheScope ? readFlagCache(localStorage, cacheScope) : null;
    flags = cached?.flags ?? {};
    emit();
    return session;
  };

  const fetchKeys = async (keys: string[]) => {
    if (!keys.length) return;
    const activeSession = await synchronizeSession();
    if (!activeSession || !active) return;
    const ticket = requestGuard.issue(activeSession.requestScopeKey);
    if (!ticket) return;

    loading = true;
    emit();
    try {
      const result = await api.evaluateFlags(keys);
      if (!requestGuard.isCurrent(ticket) || !active) return;
      if (!isFlagMap(result)) throw new Error('Feature flag response is malformed');
      flags = { ...flags, ...result };
      if (activeSession.cacheScope) {
        writeFlagCache(localStorage, activeSession.cacheScope, { flags, savedAt: Date.now() });
      }
      emit();
    } catch (error) {
      if (requestGuard.isCurrent(ticket)) console.warn('[flags] evaluate failed', error);
    } finally {
      if (requestGuard.isCurrent(ticket) && active) {
        loading = false;
        emit();
      }
    }
  };

  const refreshIfStale = async (force = false) => {
    const activeSession = await synchronizeSession();
    if (!activeSession || !active) return;
    const cached = activeSession.cacheScope ? readFlagCache(localStorage, activeSession.cacheScope) : null;
    const fresh = cached && Date.now() - cached.savedAt < STORAGE_TTL_MS;
    if (force || !fresh) await fetchKeys(Array.from(knownKeys));
  };

  const onSessionChange = () => { void refreshIfStale(); };
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === ACCESS_TOKEN_KEY) onSessionChange();
  };

  return {
    async refresh(extraKeys) {
      if (extraKeys) for (const key of extraKeys) knownKeys.add(key);
      await refreshIfStale(true);
    },
    register(key) {
      if (knownKeys.has(key)) return;
      knownKeys.add(key);
      if (!active || lazyTimer !== null) return;
      lazyTimer = setTimeout(() => {
        lazyTimer = null;
        void fetchKeys(Array.from(knownKeys));
      }, 200);
    },
    start() {
      if (active) return;
      active = true;
      window.addEventListener('focus', onSessionChange);
      window.addEventListener('online', onSessionChange);
      window.addEventListener(AUTH_CHANGE_EVENT, onSessionChange);
      window.addEventListener('storage', onStorage);
      void refreshIfStale();
    },
    stop() {
      if (!active) return;
      active = false;
      sessionVersion += 1;
      requestGuard.setScope(null);
      if (lazyTimer !== null) clearTimeout(lazyTimer);
      lazyTimer = null;
      window.removeEventListener('focus', onSessionChange);
      window.removeEventListener('online', onSessionChange);
      window.removeEventListener(AUTH_CHANGE_EVENT, onSessionChange);
      window.removeEventListener('storage', onStorage);
    },
  };
}

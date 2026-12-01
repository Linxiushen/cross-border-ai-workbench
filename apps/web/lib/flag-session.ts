export type FlagIdentity = {
  identityKey: string;
  tenantId: string;
  userId: string;
};

type FlagRequestTicket = { requestId: number; scopeKey: string };

function decodeJwtPayload(token: string): unknown {
  const payload = token.split('.')[1];
  if (!payload) return null;
  const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function decodeFlagIdentity(token: string | null): FlagIdentity | null {
  if (!token) return null;
  try {
    const payload = decodeJwtPayload(token);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const claims = payload as Record<string, unknown>;
    if (typeof claims.tenant_id !== 'string' || !claims.tenant_id.trim()) return null;
    if (typeof claims.sub !== 'string' || !claims.sub.trim()) return null;
    return {
      identityKey: JSON.stringify([claims.tenant_id, claims.sub]),
      tenantId: claims.tenant_id,
      userId: claims.sub,
    };
  } catch {
    return null;
  }
}

export function createFlagRequestGuard() {
  let activeScope: string | null = null;
  let requestId = 0;

  return {
    setScope(scopeKey: string | null) {
      if (scopeKey === activeScope) return false;
      activeScope = scopeKey;
      requestId += 1;
      return true;
    },
    issue(scopeKey: string): FlagRequestTicket | null {
      if (scopeKey !== activeScope) return null;
      requestId += 1;
      return { requestId, scopeKey };
    },
    isCurrent(ticket: FlagRequestTicket | null) {
      return ticket !== null && ticket.scopeKey === activeScope && ticket.requestId === requestId;
    },
  };
}

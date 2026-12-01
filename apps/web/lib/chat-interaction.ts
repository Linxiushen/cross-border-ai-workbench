export interface ChatDraftAttachment {
  assetId: string;
  cdnUrl: string;
  mimeType: string;
  name: string;
}

export interface ChatDraftSnapshot {
  text: string;
  attachments: ChatDraftAttachment[];
}

interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface DraftStorageOwner {
  readonly sessionStorage: DraftStorage;
}

export interface ChatDraftIdentity {
  tenantId: string;
  userId: string;
}

interface ChatKeyEvent {
  key: string;
  shiftKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

const DRAFT_PREFIX = 'neptune.chat.draft.v1:';
const MAX_DRAFT_ATTACHMENTS = 60;

export function chatDraftKey(identity: ChatDraftIdentity | null, conversationId?: string, taskId?: string): string | null {
  if (!identity?.tenantId.trim() || !identity.userId.trim()) return null;
  const owner = `tenant:${encodeURIComponent(identity.tenantId)}:user:${encodeURIComponent(identity.userId)}`;
  const scope = conversationId
    ? `conversation:${encodeURIComponent(conversationId)}`
    : taskId
      ? `task:${encodeURIComponent(taskId)}`
      : 'new';
  return `${DRAFT_PREFIX}${owner}:${scope}`;
}

export function getChatDraftStorage(owner: DraftStorageOwner): DraftStorage | null {
  try { return owner.sessionStorage; } catch { return null; }
}

function parseAttachment(value: unknown): ChatDraftAttachment | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<ChatDraftAttachment>;
  if (
    typeof candidate.assetId !== 'string'
    || typeof candidate.cdnUrl !== 'string'
    || typeof candidate.mimeType !== 'string'
    || typeof candidate.name !== 'string'
  ) return null;
  return {
    assetId: candidate.assetId,
    cdnUrl: candidate.cdnUrl,
    mimeType: candidate.mimeType,
    name: candidate.name,
  };
}

export function readChatDraft(storage: DraftStorage | null, key: string | null): ChatDraftSnapshot {
  if (!storage || !key) return { text: '', attachments: [] };
  try {
    const raw = storage.getItem(key);
    if (!raw) return { text: '', attachments: [] };
    const parsed = JSON.parse(raw) as { text?: unknown; attachments?: unknown };
    const attachments = Array.isArray(parsed?.attachments)
      ? parsed.attachments.map(parseAttachment).filter((item): item is ChatDraftAttachment => item !== null).slice(0, MAX_DRAFT_ATTACHMENTS)
      : [];
    return {
      text: typeof parsed?.text === 'string' ? parsed.text : '',
      attachments,
    };
  } catch {
    return { text: '', attachments: [] };
  }
}

export function writeChatDraft(storage: DraftStorage | null, key: string | null, draft: ChatDraftSnapshot): void {
  if (!storage || !key) return;
  try {
    const attachments = draft.attachments.slice(0, MAX_DRAFT_ATTACHMENTS);
    if (!draft.text.trim() && attachments.length === 0) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify({ text: draft.text, attachments }));
  } catch {
    // Draft persistence is best-effort in private browsing and low-storage states.
  }
}

export function clearChatDraft(storage: DraftStorage | null, key: string | null): void {
  if (!storage || !key) return;
  try { storage.removeItem(key); } catch { /* best effort */ }
}

export function shouldSubmitChatKey(event: ChatKeyEvent, enterSends: boolean): boolean {
  return enterSends
    && event.key === 'Enter'
    && !event.shiftKey
    && !event.isComposing
    && event.keyCode !== 229;
}

export function isNearChatBottom(
  metrics: { scrollHeight: number; scrollTop: number; clientHeight: number },
  threshold = 96,
): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= threshold;
}

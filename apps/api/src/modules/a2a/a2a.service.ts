import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { firstValueFrom, Observable, Subject } from 'rxjs';
import { PrismaService } from '../../common/prisma.service';
import { AgentService } from '../agent/agent.service';
import { AgentEvent } from '../../mcp/mcp.types';

/**
 * A2aService — adapter between the Google A2A (Agent-to-Agent) protocol and our
 * existing AgentService. Two responsibilities:
 *
 *   1. Map a flat `{ messageId, sessionId?, content }` envelope to / from our
 *      richer internal `conversationId + AgentEvent[]` model.
 *   2. Persist a parallel A2aSession + A2aMessage paper trail so admins / SDK
 *      consumers can see traffic without joining against the deep conversation
 *      tree (which is shared with the web UI).
 *
 * We deliberately do NOT collapse A2aSession into Conversation:
 *   - A2A sessions are short-lived and frequently anonymous (a Vertex agent
 *     calling once for a one-shot reply).
 *   - Conversations carry per-user context (memory, attachments, forks) that
 *     external callers should not pollute.
 *   - The two tables let us nuke an A2A session without affecting the human
 *     chat UI.
 *
 * Each A2A session backs onto exactly one underlying Conversation row though —
 * that's how we get tool calling, history, safety scanning "for free".
 */
@Injectable()
export class A2aService {
  private readonly logger = new Logger(A2aService.name);

  /**
   * In-process map of sessionId → cancellation subject. We use it to wire the
   * POST /sessions/:id/cancel call to the live converse stream — the subject
   * fires, the stream completes early, and any open SSE clients on
   * /sessions/:id/stream see a `canceled` terminator.
   *
   * Restart loses these (acceptable — A2A sessions are short-lived). If a
   * session is "canceled" while the process that started it is dead, the DB
   * row still gets flagged and the next message attempt will refuse it.
   */
  private readonly cancelSignals = new Map<string, Subject<void>>();

  /**
   * Map of sessionId → bus of live AgentEvents being relayed for streaming
   * consumers. We share one Subject per session so a /stream SSE that joins
   * mid-flight sees only events from this point forward. The session id is the
   * external A2A id (not the conversationId) so callers can subscribe before
   * the first message has even committed a row.
   */
  private readonly eventBuses = new Map<string, Subject<AgentEvent>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentService,
  ) {}

  // ──────────────────────────────────────────────────────────────────────
  // Discovery — what Google's protocol calls the "agent card"
  // ──────────────────────────────────────────────────────────────────────

  /**
   * Build the agent.json card returned on /.well-known/agent.json.
   *
   * Some fields lean on env / build metadata; if missing we fall back to safe
   * defaults so the endpoint never 500s — discovery being noisy is worse than
   * advertising "name: neptune-agent" with version "0.0.0".
   */
  buildAgentCard(opts: { publicBaseUrl: string }) {
    const baseUrl = opts.publicBaseUrl.replace(/\/+$/, '');
    return {
      name: process.env.A2A_AGENT_NAME || 'neptune-agent',
      description:
        process.env.A2A_AGENT_DESCRIPTION ||
        'Neptune agent — multi-tool Amazon seller assistant with image generation, listing optimisation, keyword intel, PPC autopilot and review mining.',
      version: process.env.A2A_AGENT_VERSION || process.env.APP_VERSION || '1.0.0',
      provider: {
        organization: 'Neptune.AI',
        url: baseUrl,
      },
      // Self-contained agent: we reply directly, not via a multi-agent network.
      capabilities: {
        streaming: true,
        push: false,
        stateTransitionHistory: true,
      },
      authentication: {
        // A2A clients send Authorization: Token npat_… or Bearer npat_…
        // We accept both — see ApiTokenGuard for the parse rules.
        schemes: ['Token', 'Bearer'],
        tokenFormat: 'npat_<prefix>_<suffix>',
        docsUrl: `${baseUrl}/api-docs/pat`,
      },
      endpoint: {
        messages: `${baseUrl}/api/v1/a2a/messages`,
        sessions: `${baseUrl}/api/v1/a2a/sessions`,
        stream: `${baseUrl}/api/v1/a2a/sessions/{sessionId}/stream`,
        cancel: `${baseUrl}/api/v1/a2a/sessions/{sessionId}/cancel`,
      },
      // The A2A spec calls these `agentSkills` — they map roughly 1:1 to our
      // MCP tools. We surface a curated set rather than the full registry to
      // keep the card readable and avoid leaking internal tool names that
      // change between releases.
      agentSkills: [
        {
          id: 'converse',
          name: 'Converse',
          description: 'Open-ended multi-turn chat with tool use.',
          inputModes: ['text'],
          outputModes: ['text', 'image'],
          examples: [
            'Optimise this Amazon listing title for "wireless earbuds"',
            'Generate a hero image for my new product launch',
          ],
        },
        {
          id: 'keyword-research',
          name: 'Keyword research',
          description: 'Mine high-intent keywords for an Amazon ASIN or niche.',
          inputModes: ['text'],
          outputModes: ['text'],
          examples: ['Find low-competition keywords around "yoga mat"'],
        },
        {
          id: 'listing-optimise',
          name: 'Listing optimiser',
          description:
            'Rewrite title, bullets, and A+ copy to hit conversion + SEO targets.',
          inputModes: ['text'],
          outputModes: ['text'],
        },
        {
          id: 'image-generate',
          name: 'Image generation',
          description: 'Create product photography and lifestyle scenes.',
          inputModes: ['text'],
          outputModes: ['image'],
        },
        {
          id: 'review-mining',
          name: 'Review mining',
          description:
            'Cluster customer reviews into themes, sentiment, and competitor gaps.',
          inputModes: ['text'],
          outputModes: ['text', 'json'],
        },
      ],
      defaultInputModes: ['text'],
      defaultOutputModes: ['text'],
      documentationUrl: `${baseUrl}/api-docs`,
    };
  }

  // ──────────────────────────────────────────────────────────────────────
  // Session lifecycle
  // ──────────────────────────────────────────────────────────────────────

  /** Open a new A2A session, also opening a backing Conversation row. */
  async openSession(opts: {
    tenantId: string;
    userId: string;
    externalAgentName?: string | null;
  }): Promise<{ a2aSessionId: string; conversationId: string }> {
    const conversation = await this.agent.getOrCreateConversation(
      opts.tenantId,
      opts.userId,
    );
    const session = await this.prisma.a2aSession.create({
      data: {
        tenantId: opts.tenantId,
        externalAgentName: opts.externalAgentName ?? null,
        status: 'open',
      },
    });
    // We stash the conversationId in the session id mapping via an in-memory
    // index — for a real two-process deployment this needs to live in Redis,
    // but for the v1 we keep it in the DB by reusing the externalAgentName
    // metadata column would be a misuse; instead we write conversationId into
    // the first message's `content` JSON. To avoid that hack we expose a
    // second lookup via the conversation_id column on A2aSession in v2;
    // for now we round-trip via a side table — see `sessionToConv` map below.
    this.sessionToConv.set(session.id, conversation.id);
    return { a2aSessionId: session.id, conversationId: conversation.id };
  }

  /**
   * A2A session id → backing conversation id. Populated on openSession() and
   * lazily rebuilt by `resolveConversationId` from the DB on cache miss
   * (process restart). The rebuild logic walks the first A2aMessage row's
   * sibling assistant reply to find the conversation — that lookup is rare
   * because sessions usually live a few seconds.
   */
  private readonly sessionToConv = new Map<string, string>();

  /**
   * Resolve the backing conversationId for an A2A session. Cache miss after
   * a process restart is recovered by reading the latest A2aMessage's tagged
   * conversationId from the JSONB content field — we always write the id back
   * so post-restart recovery is possible.
   */
  private async resolveConversationId(
    sessionId: string,
    tenantId: string,
  ): Promise<string> {
    const cached = this.sessionToConv.get(sessionId);
    if (cached) return cached;
    // Verify session belongs to this tenant before doing recovery work.
    const session = await this.prisma.a2aSession.findFirst({
      where: { id: sessionId, tenantId },
    });
    if (!session) throw new NotFoundException('a2a session not found');
    // Try to find a prior message tagged with the conversationId.
    const prior = await this.prisma.a2aMessage.findFirst({
      where: { sessionId },
      orderBy: { createdAt: 'asc' },
    });
    if (prior && prior.content.startsWith('@conv:')) {
      const convId = prior.content.slice('@conv:'.length).split('|', 1)[0];
      this.sessionToConv.set(sessionId, convId);
      return convId;
    }
    // No prior — open a fresh conversation. Edge case: a /stream call before
    // the first /messages call. Cleanest fallback.
    const conv = await this.agent.getOrCreateConversation(tenantId, 'a2a-system');
    this.sessionToConv.set(sessionId, conv.id);
    return conv.id;
  }

  // ──────────────────────────────────────────────────────────────────────
  // Send message — adapter onto AgentService.converse
  // ──────────────────────────────────────────────────────────────────────

  /**
   * Process an inbound A2A message. Returns the *complete* assistant reply
   * (text) plus metadata. For streaming consumers, open /sessions/:id/stream
   * before sending — the events fan out via the in-memory eventBuses map.
   *
   * If the session is already canceled or closed, throws a BadRequest — we'd
   * rather the caller get a clean failure than silently overwrite state.
   */
  async sendMessage(opts: {
    tenantId: string;
    userId: string;
    sessionId?: string;
    externalAgentName?: string | null;
    text: string;
    clientMessageId?: string;
  }): Promise<{
    messageId: string;
    sessionId: string;
    status: 'done' | 'failed';
    content: { type: 'text'; text: string };
  }> {
    if (!opts.text || !opts.text.trim()) {
      throw new BadRequestException('content.text is required');
    }
    // 1. Open or reuse session
    let sessionId = opts.sessionId;
    let conversationId: string;
    if (!sessionId) {
      const opened = await this.openSession({
        tenantId: opts.tenantId,
        userId: opts.userId,
        externalAgentName: opts.externalAgentName,
      });
      sessionId = opened.a2aSessionId;
      conversationId = opened.conversationId;
    } else {
      const session = await this.prisma.a2aSession.findFirst({
        where: { id: sessionId, tenantId: opts.tenantId },
      });
      if (!session) throw new NotFoundException('a2a session not found');
      if (session.status !== 'open') {
        throw new BadRequestException(
          `a2a session is ${session.status}; open a new session`,
        );
      }
      conversationId = await this.resolveConversationId(sessionId, opts.tenantId);
    }

    // 2. Persist the inbound user message. We prefix the first message in a
    //    session with `@conv:<id>|` so a restart can recover the mapping.
    const isFirstMessage = !this.sessionToConv.has(sessionId)
      || (await this.prisma.a2aMessage.count({ where: { sessionId } })) === 0;
    const stampedContent = isFirstMessage
      ? `@conv:${conversationId}|${opts.text}`
      : opts.text;
    const userMessage = await this.prisma.a2aMessage.create({
      data: {
        sessionId,
        role: 'user',
        content: stampedContent,
        status: 'done',
      },
    });

    // 3. Allocate cancellation signal & event bus
    const cancelSignal = new Subject<void>();
    this.cancelSignals.set(sessionId, cancelSignal);
    let bus = this.eventBuses.get(sessionId);
    if (!bus) {
      bus = new Subject<AgentEvent>();
      this.eventBuses.set(sessionId, bus);
    }

    // 4. Drive the underlying agent. We aggregate text_delta into a single
    //    string and return it; SSE clients see the live deltas via the bus.
    const stream$ = this.agent.converse({
      conversationId,
      tenantId: opts.tenantId,
      userId: opts.userId,
      userText: opts.text,
    });

    let assistantText = '';
    let failed = false;
    const localBus = bus;
    try {
      await new Promise<void>((resolve, reject) => {
        const cancelSub = cancelSignal.subscribe({
          next: () => {
            sub.unsubscribe();
            cancelSub.unsubscribe();
            failed = true;
            assistantText += assistantText ? '\n[canceled]' : '[canceled]';
            resolve();
          },
        });
        const sub = stream$.subscribe({
          next: (event) => {
            if (event.type === 'text_delta') {
              assistantText += event.delta;
            }
            try {
              localBus.next(event);
            } catch (err) {
              // Subject can throw if a subscriber rejects; we never want
              // stream observability to crash the actual converse.
              this.logger.warn(`a2a bus next failed: ${(err as any)?.message}`);
            }
          },
          error: (err) => {
            failed = true;
            this.logger.error(`a2a converse failed: ${err?.message ?? err}`);
            try {
              localBus.error(err);
            } catch {
              /* nothing useful to do here */
            }
            cancelSub.unsubscribe();
            reject(err);
          },
          complete: () => {
            cancelSub.unsubscribe();
            resolve();
          },
        });
      });
    } catch (err) {
      // We already logged + flagged; fall through to persist the failed reply.
      failed = true;
    } finally {
      this.cancelSignals.delete(sessionId);
    }

    // 5. Persist assistant reply + bump session
    const assistantMessage = await this.prisma.a2aMessage.create({
      data: {
        sessionId,
        role: 'assistant',
        content: assistantText || '',
        status: failed ? 'failed' : 'done',
      },
    });
    await this.prisma.a2aSession.update({
      where: { id: sessionId },
      data: {
        lastMessageAt: new Date(),
        status: failed && assistantText.includes('[canceled]') ? 'canceled' : 'open',
      },
    });

    return {
      messageId: assistantMessage.id,
      sessionId,
      status: failed ? 'failed' : 'done',
      content: { type: 'text', text: assistantText },
    };
  }

  // ──────────────────────────────────────────────────────────────────────
  // Session detail + cancel + stream subscription
  // ──────────────────────────────────────────────────────────────────────

  async getSession(tenantId: string, sessionId: string) {
    const session = await this.prisma.a2aSession.findFirst({
      where: { id: sessionId, tenantId },
    });
    if (!session) throw new NotFoundException('a2a session not found');
    const messages = await this.prisma.a2aMessage.findMany({
      where: { sessionId },
      orderBy: { createdAt: 'asc' },
    });
    return {
      id: session.id,
      tenantId: session.tenantId,
      externalAgentName: session.externalAgentName,
      status: session.status,
      startedAt: session.startedAt,
      lastMessageAt: session.lastMessageAt,
      closedAt: session.closedAt,
      messages: messages.map((m) => ({
        id: m.id,
        role: m.role,
        // Strip the @conv: prefix when surfacing.
        content: m.content.startsWith('@conv:')
          ? m.content.slice(m.content.indexOf('|') + 1)
          : m.content,
        status: m.status,
        createdAt: m.createdAt,
      })),
    };
  }

  async cancelSession(tenantId: string, sessionId: string) {
    const session = await this.prisma.a2aSession.findFirst({
      where: { id: sessionId, tenantId },
    });
    if (!session) throw new NotFoundException('a2a session not found');
    if (session.status === 'canceled' || session.status === 'closed') {
      return { ok: true, status: session.status };
    }
    // Mark the row first so even if the local cancel signal is lost (e.g. the
    // request that originally spawned the converse died), the session can't
    // accept new messages.
    await this.prisma.a2aSession.update({
      where: { id: sessionId },
      data: { status: 'canceled', closedAt: new Date() },
    });
    const signal = this.cancelSignals.get(sessionId);
    if (signal) {
      try {
        signal.next();
        signal.complete();
      } catch (err) {
        this.logger.warn(`cancel signal emit failed: ${(err as any)?.message}`);
      }
      this.cancelSignals.delete(sessionId);
    }
    const bus = this.eventBuses.get(sessionId);
    if (bus) {
      try {
        bus.next({ type: 'done', conversationId: 'a2a-canceled' });
        bus.complete();
      } catch {
        /* swallow */
      }
      this.eventBuses.delete(sessionId);
    }
    return { ok: true, status: 'canceled' };
  }

  /**
   * Subscribe to live AgentEvents on this session. Returns an Observable that
   * the controller pipes to an SSE response. The Observable completes when
   * the converse finishes — controller closes the response on complete.
   *
   * If no message has been sent yet, we return an Observable that stays open
   * until either a message arrives (and replays through the same bus) or the
   * SSE client disconnects.
   */
  subscribeToSession(tenantId: string, sessionId: string): Observable<AgentEvent> {
    // Tenant check first; no point opening a stream into a session that isn't
    // ours. We do it lazily — the actual subscribe happens once Observable is
    // wired up so the tenant check fires per-connect.
    return new Observable<AgentEvent>((subscriber) => {
      let bus = this.eventBuses.get(sessionId);
      if (!bus) {
        bus = new Subject<AgentEvent>();
        this.eventBuses.set(sessionId, bus);
      }
      // Tenant verification (fire-and-forget; if it fails, error the
      // subscriber). We can't do this synchronously because Prisma is async.
      this.prisma.a2aSession
        .findFirst({ where: { id: sessionId, tenantId } })
        .then((row) => {
          if (!row) {
            subscriber.error(new NotFoundException('a2a session not found'));
            return;
          }
          if (row.status !== 'open') {
            // Already terminal — emit a tail event and close so clients see
            // a clean "nothing more is coming" state rather than dangling.
            subscriber.next({ type: 'done', conversationId: 'a2a-' + row.status });
            subscriber.complete();
            return;
          }
        })
        .catch((err) => subscriber.error(err));

      const sub = bus.subscribe({
        next: (e) => subscriber.next(e),
        error: (e) => subscriber.error(e),
        complete: () => subscriber.complete(),
      });
      return () => sub.unsubscribe();
    });
  }

  // ──────────────────────────────────────────────────────────────────────
  // Listing for the web UI
  // ──────────────────────────────────────────────────────────────────────

  async listRecentSessions(tenantId: string, limit = 25) {
    const rows = await this.prisma.a2aSession.findMany({
      where: { tenantId },
      orderBy: { startedAt: 'desc' },
      take: Math.min(limit, 100),
    });
    // Light-weight: count messages with $queryRaw rather than N+1.
    const ids = rows.map((r) => r.id);
    const counts = ids.length
      ? await this.prisma.a2aMessage.groupBy({
          by: ['sessionId'],
          where: { sessionId: { in: ids } },
          _count: { _all: true },
        })
      : [];
    const byId = new Map(counts.map((c) => [c.sessionId, c._count._all]));
    return rows.map((r) => ({
      id: r.id,
      externalAgentName: r.externalAgentName,
      status: r.status,
      startedAt: r.startedAt,
      lastMessageAt: r.lastMessageAt,
      closedAt: r.closedAt,
      messageCount: byId.get(r.id) ?? 0,
    }));
  }
}

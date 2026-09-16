import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export async function GET() {
  try {
    const r = await fetch(`${API}/api/v1/.well-known/agent.json`, {
      cache: 'no-store',
    });
    if (r.ok) {
      const j = await r.json();
      return NextResponse.json(j);
    }
  } catch {}
  return NextResponse.json({
    name: 'Neptune.AI',
    description: 'Cross-border e-commerce Agentic SaaS — discoverable via A2A.',
    version: '2026.05',
    protocolVersion: 'a2a/v1',
    endpoint: `${API}/api/v1/a2a/messages`,
    authentication: { type: 'bearer-token', tokenType: 'personal-access-token' },
    capabilities: { streaming: true, push: false },
    agentSkills: [
      'agent.converse',
      'workflow.run',
      'opportunity.scan',
      'listing.draft',
    ],
  });
}

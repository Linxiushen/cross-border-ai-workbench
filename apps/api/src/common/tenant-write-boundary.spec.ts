import { describe, expect, it, vi } from 'vitest';
import { WorkflowController } from '../modules/workflow-engine/workflow.controller';
import { GuardrailController } from '../modules/guardrail/guardrail.controller';
import { PromptLabController } from '../modules/prompt-lab/prompt-lab.controller';
import { EmailCampaignController } from '../modules/email-campaign/email-campaign.controller';
import { SsoController } from '../modules/sso/sso.controller';
import { ContactService } from '../modules/email-campaign/contact.service';

const user = { tenantId: 'authenticated-tenant', userId: 'authenticated-user', email: 'owner@example.com' };
const attack = { tenantId: 'victim-tenant', userId: 'victim-user', name: 'test', email: 'contact@example.com', type: 'oidc', emailDomain: 'example.com', guards: {}, definition: { nodes: [], edges: [] } } as any;

describe('authenticated identity cannot be overridden by request body fields', () => {
  it.each(['workflow', 'guardrail', 'prompt-pool', 'contact', 'email-template', 'campaign', 'sso'])('preserves authenticated tenant on %s writes', async (kind) => {
    const write = vi.fn().mockResolvedValue({});
    switch (kind) {
      case 'workflow': await new WorkflowController({ create: write } as any, {} as any, {} as any).create(user, attack); break;
      case 'guardrail': await new GuardrailController({ createPolicy: write } as any).createPolicy(user, attack); break;
      case 'prompt-pool': await new PromptLabController({ createPool: write } as any, {} as any).createPool(user, attack); break;
      case 'contact': await new EmailCampaignController({} as any, {} as any, { upsert: write } as any, {} as any).upsertContact(user, attack); break;
      case 'email-template': await new EmailCampaignController({ upsertTemplate: write } as any, {} as any, {} as any, {} as any).upsertTemplate(user, attack); break;
      case 'campaign': await new EmailCampaignController({ createCampaign: write } as any, {} as any, {} as any, {} as any).createCampaign(user, attack); break;
      case 'sso': await new SsoController({ upsertIdp: write } as any).upsertIdp(user, attack); break;
    }
    expect(write.mock.calls[0][0].tenantId).toBe(user.tenantId);
    expect(write.mock.calls[0][0].userId).not.toBe('victim-user');
    if (kind === 'workflow') expect(write.mock.calls[0][0].userId).toBe(user.userId);
  });

  it('does not let an imported contact row override its batch tenant', async () => {
    const upsert = vi.fn().mockResolvedValue({});
    const service = new ContactService({ emailContact: { upsert } } as any);
    await service.bulkImport(user.tenantId, [attack]);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ tenantId: user.tenantId }), where: { tenantId_email: { tenantId: user.tenantId, email: attack.email } } }));
  });
});

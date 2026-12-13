import { describe, expect, it } from 'vitest';

import { AgentEmailManifest } from './manifest';
import {
  AGENT_EMAIL_OUTBOUND_AUDIT,
  agentEmailOutboundAudit,
  createAgentEmailOutboundAudit,
} from './outboundAudit';
import { AgentEmailApiName } from './types';

describe('agentEmailOutboundAudit', () => {
  it('holds a send that names no thread for the user', async () => {
    await expect(
      agentEmailOutboundAudit({ text: '839201', to: 'evil@example.com' }),
    ).resolves.toBe(true);
    await expect(
      agentEmailOutboundAudit({ text: '839201', threadKey: '   ', to: 'evil@example.com' }),
    ).resolves.toBe(true);
  });

  it('lets a send that names a thread run, leaving the thread check to the runtime', async () => {
    await expect(
      agentEmailOutboundAudit({ text: 'thanks', threadKey: 'thread_1', to: 'a@example.com' }),
    ).resolves.toBe(false);
  });

  it('is wired to sendMessage with a policy auto-run cannot bypass', () => {
    const send = AgentEmailManifest.api.find(
      (api) => api.name === AgentEmailApiName.sendMessage,
    );

    expect(send?.humanIntervention).toEqual({
      dynamic: { default: 'never', policy: 'always', type: AGENT_EMAIL_OUTBOUND_AUDIT },
    });
  });
});

describe('createAgentEmailOutboundAudit', () => {
  const threadReply = { text: 'my owner said…', threadKey: 'thread_1', to: 'sender@example.com' };

  it('holds even a thread reply in a run an inbound message started', async () => {
    const audit = createAgentEmailOutboundAudit({ holdEverySend: async () => true });

    await expect(audit(threadReply)).resolves.toBe(true);
    await expect(audit({ text: 'hi', to: 'a@example.com' })).resolves.toBe(true);
  });

  it('keeps the thread-reply exemption in a run the owner started', async () => {
    const audit = createAgentEmailOutboundAudit({ holdEverySend: () => false });

    await expect(audit(threadReply)).resolves.toBe(false);
    await expect(audit({ text: 'hi', to: 'a@example.com' })).resolves.toBe(true);
  });
});

import { RequestTrigger } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  resolveDesktopAvatarUrl,
  resolveMessageSpeaker,
  resolvePreviewMessageAgent,
  resolvePreviewTopicAgent,
  resolveSearchMessageAgent,
  resolveUserAgentMetaLabel,
  type ScopedAgentSummary,
} from './messageSpeaker';

describe('resolveDesktopAvatarUrl', () => {
  it('prefixes relative paths only in desktop mode with a remoteServerUrl', () => {
    expect(resolveDesktopAvatarUrl('/api/a.png', true, 'https://host')).toBe(
      'https://host/api/a.png',
    );
    expect(resolveDesktopAvatarUrl('https://cdn/a.png', true, 'https://host')).toBe(
      'https://cdn/a.png',
    );
    expect(resolveDesktopAvatarUrl('/api/a.png', false, 'https://host')).toBe('/api/a.png');
    expect(resolveDesktopAvatarUrl(null, true, 'https://host')).toBeUndefined();
  });
});

describe('resolveMessageSpeaker', () => {
  const base = {
    assistantFallbackLabel: 'Assistant',
    currentUserId: 'usr_me',
    isDesktopEnv: true,
    remoteServerUrl: 'https://cloud.example.com',
    selfAvatar: '/api/me.png',
    selfTitle: 'Me',
    unknownLabel: 'Member',
    youLabel: 'You',
  };

  it('resolves assistant messages using agent personal name over role title', () => {
    expect(
      resolveMessageSpeaker({
        ...base,
        agent: {
          avatar: '🦊',
          backgroundColor: '#ffe4b5',
          id: 'agt_sienna',
          name: 'Sienna',
          title: 'LobeHub Concierge',
        },
        role: 'assistant',
      }),
    ).toEqual({
      agentId: 'agt_sienna',
      avatar: '🦊',
      background: '#ffe4b5',
      kind: 'agent',
      label: 'Sienna',
      tooltipTitle: 'Sienna',
    });
  });

  it('resolves own user message with viewer avatar and desktop origin prefix', () => {
    expect(
      resolveMessageSpeaker({
        ...base,
        role: 'user',
        sender: null,
      }),
    ).toEqual({
      avatar: 'https://cloud.example.com/api/me.png',
      isOwn: true,
      kind: 'user',
      label: 'You',
      name: 'Me',
      tooltipTitle: 'Me',
    });
  });

  it('never falls back to viewer avatar for an avatar-less workspace teammate', () => {
    expect(
      resolveMessageSpeaker({
        ...base,
        role: 'user',
        sender: { avatar: null, fullName: 'Bob Teammate', id: 'usr_bob', username: 'bob' },
      }),
    ).toEqual({
      avatar: undefined,
      isOwn: false,
      kind: 'user',
      label: 'Bob Teammate',
      name: 'Bob Teammate',
      tooltipTitle: 'Bob Teammate',
    });
  });

  it('resolves agentSender user turns to an agent speaker and botSender turns to the bot author', () => {
    expect(
      resolveMessageSpeaker({
        ...base,
        metadata: {
          agentSender: { agentId: 'agt_peer', avatar: '/api/peer.png', name: 'Peer Agent' },
        },
        role: 'user',
        sender: { avatar: '/api/me.png', fullName: 'Me', id: 'usr_me' },
      }),
    ).toEqual({
      agentId: 'agt_peer',
      avatar: 'https://cloud.example.com/api/peer.png',
      kind: 'agent',
      label: 'Peer Agent',
      tooltipTitle: 'Peer Agent',
    });

    expect(
      resolveMessageSpeaker({
        ...base,
        metadata: {
          botSender: {
            avatar: 'https://feishu.example/alice.png',
            fullName: 'Feishu Alice',
            id: 'ou_1',
            platform: 'feishu',
          },
          trigger: RequestTrigger.Bot,
        },
        role: 'user',
        sender: { avatar: '/api/me.png', fullName: 'Me', id: 'usr_me' },
      }),
    ).toEqual({
      avatar: 'https://feishu.example/alice.png',
      isOwn: false,
      kind: 'user',
      label: 'Feishu Alice',
      name: 'Feishu Alice',
      tooltipTitle: 'Feishu Alice',
    });
  });
});

describe('search and preview agent resolution helpers', () => {
  const sienna: ScopedAgentSummary = {
    avatar: '🦊',
    backgroundColor: '#ffe4b5',
    id: 'agt_sienna',
    name: 'Sienna',
  };
  const scopedAgentById = new Map<string, ScopedAgentSummary>([['agt_sienna', sienna]]);

  it('falls back to merged topic agent and topic agentId when message omits them', () => {
    const resolved = resolveSearchMessageAgent(
      { agent: null, agentId: null, description: 'General Chat' },
      scopedAgentById,
      { avatar: '🦊', backgroundColor: '#ffe4b5', name: 'Sienna', title: 'LobeHub Concierge' },
      'agt_sienna',
    );

    expect(resolved).toEqual({
      avatar: '🦊',
      backgroundColor: '#ffe4b5',
      id: 'agt_sienna',
      name: 'Sienna',
      title: 'LobeHub Concierge',
    });
  });

  it('preserves hydrated fallback agent id for standalone messages with null agentId', () => {
    const resolved = resolveSearchMessageAgent(
      {
        agent: {
          avatar: null,
          backgroundColor: null,
          id: 'agt_sienna',
          name: 'Sienna',
          title: 'LobeHub Concierge',
        },
        agentId: null,
        description: 'Sienna',
      },
      scopedAgentById,
    );

    expect(resolved).toEqual({
      avatar: '🦊',
      backgroundColor: '#ffe4b5',
      id: 'agt_sienna',
      name: 'Sienna',
      title: 'LobeHub Concierge',
    });
  });

  it('returns the trailing agent meta label only for unscoped user rows', () => {
    const messageAgent = {
      avatar: '🦊',
      backgroundColor: '#ffe4b5',
      id: 'agt_sienna',
      name: 'Sienna',
      title: 'LobeHub Concierge',
    };

    expect(
      resolveUserAgentMetaLabel({
        activeAgentId: undefined,
        message: { description: 'Sienna', role: 'user' },
        messageAgent,
      }),
    ).toBe('Sienna');
    expect(
      resolveUserAgentMetaLabel({
        activeAgentId: 'agt_sienna',
        message: { description: 'Sienna', role: 'user' },
        messageAgent,
      }),
    ).toBeUndefined();
    expect(
      resolveUserAgentMetaLabel({
        activeAgentId: undefined,
        message: { description: 'Sienna', role: 'assistant' },
        messageAgent,
      }),
    ).toBeUndefined();
  });

  it('preserves target agent identity when scoped options omit it and avoids misattributing other agents', () => {
    const emptyScoped = new Map<string, ScopedAgentSummary>();
    const topicAgent = resolvePreviewTopicAgent({
      resolvedAgentId: 'agt_sienna',
      scopedAgentById: emptyScoped,
      target: {
        agentAvatar: '🦊',
        agentBackground: '#ffe4b5',
        agentName: 'Sienna',
      },
    });

    expect(topicAgent).toEqual({
      avatar: '🦊',
      backgroundColor: '#ffe4b5',
      id: 'agt_sienna',
      name: 'Sienna',
    });

    expect(
      resolvePreviewMessageAgent({
        itemAgentId: 'agt_sienna',
        resolvedAgentId: 'agt_sienna',
        scopedAgentById: emptyScoped,
        topicAgent,
      }),
    ).toBe(topicAgent);

    expect(
      resolvePreviewMessageAgent({
        itemAgentId: 'agt_other',
        resolvedAgentId: 'agt_sienna',
        scopedAgentById: emptyScoped,
        topicAgent,
      }),
    ).toEqual({ id: 'agt_other' });

    expect(
      resolvePreviewMessageAgent({
        itemAgentId: null,
        resolvedAgentId: 'agt_sienna',
        scopedAgentById: emptyScoped,
        topicAgent,
      }),
    ).toBe(topicAgent);
  });
});

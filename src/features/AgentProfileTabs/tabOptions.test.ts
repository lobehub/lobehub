import { PuzzleIcon } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';

import {
  addBusinessAgentProfileTabs,
  type AgentProfileTab,
  buildAgentProfileTabOptions,
  buildAgentProfileTabPath,
  getAgentProfileTab,
  groupAgentProfileTabOptions,
} from './tabOptions';

vi.mock('@/business/client/agentProfileTabs', () => ({ businessAgentProfileTabs: ['added'] }));

const labels = {
  'automations': 'tab.automations',
  'channel': 'tab.integration',
  'character': 'agentTab.character',
  'credentials': 'creds.agent.title',
  'deliveries': 'tab.deliveries',
  'engine': 'tab.engine',
  'environment': 'tab.environment',
  'graph': 'agentTab.graph',
  'inbox': 'tab.inbox',
  'instruction': 'tab.instruction',
  'knowledge': 'tab.knowledge',
  'mail': 'tab.mail',
  'permission': 'permission.page.entry',
  'pet': 'agentTab.lobePet',
  'profile': 'tab.profile',
  'self-evolving': 'title',
  'share': 'share',
  'skills': 'tab.skills',
  'statistics': 'usageStats.title',
  'tools': 'tab.tools',
  'webhook': 'tab.webhook',
};

describe('buildAgentProfileTabPath', () => {
  it('builds the sub-route of the agent', () => {
    expect(buildAgentProfileTabPath('agt_1', 'statistics')).toBe('/agent/agt_1/statistics');
    expect(buildAgentProfileTabPath('agt_1', 'pet')).toBe('/agent/agt_1/pet');
  });

  it('shows the pet tab under shape only when lobePetSupported is enabled', () => {
    const base = {
      active: 'profile' as const,
      canConfigure: true,
      heterogeneous: false,
      labels,
      mailSupported: false,
      selfLearningSupported: false,
      shareSupported: false,
    };

    const hidden = buildAgentProfileTabOptions({ ...base, lobePetSupported: false });
    expect(hidden.some(({ value }) => value === 'pet')).toBe(false);

    const shown = buildAgentProfileTabOptions({ ...base, lobePetSupported: true });
    expect(shown.some(({ value }) => value === 'pet')).toBe(true);
    const shapeGroup = groupAgentProfileTabOptions(shown).find(({ key }) => key === 'shape');
    expect(shapeGroup?.options.map(({ value }) => value)).toEqual([
      'character',
      'pet',
      'instruction',
      'knowledge',
    ]);
    expect(getAgentProfileTab('/agent/agt_1/pet')).toBe('pet');
  });
});

describe('pages a deployment adds', () => {
  const added = {
    after: 'knowledge' as const,
    icon: PuzzleIcon,
    label: 'Added',
    value: 'added' as never,
  };
  const knowledge = { label: 'tab.knowledge', value: 'knowledge' as const };
  const instruction = { label: 'tab.instruction', value: 'instruction' as const };
  const engine = { label: 'tab.engine', value: 'engine' as const };

  it('recognises their URLs as part of the profile group', () => {
    expect(getAgentProfileTab('/acme/agent/agt_1/added')).toBe('added');
    expect(getAgentProfileTab('/agent/agt_1/added/other')).toBeUndefined();
  });

  it('lists one after the page it names, in the same section', () => {
    const options = addBusinessAgentProfileTabs([instruction, knowledge, engine], [added]);

    expect(options.map(({ value }) => value)).toEqual([
      'instruction',
      'knowledge',
      'added',
      'engine',
    ]);
    expect(
      groupAgentProfileTabOptions(options).map(({ key, options }) => [
        key,
        options.map(({ value }) => value),
      ]),
    ).toEqual([
      ['shape', ['instruction', 'knowledge', 'added']],
      ['setup', ['engine']],
    ]);
  });

  it('keeps one whose neighbour is hidden', () => {
    const options = addBusinessAgentProfileTabs([engine], [added]);

    expect(groupAgentProfileTabOptions(options).map(({ key }) => key)).toEqual(['shape', 'setup']);
  });

  it('puts one named like a built-in page in its place, listed once', () => {
    const onOpen = () => {};
    const share = { ...added, after: 'permission' as const, onOpen, value: 'share' as const };
    const permission = { label: 'permission', value: 'permission' as const };
    const options = addBusinessAgentProfileTabs(
      [permission, { label: 'share', value: 'share' }],
      [share],
    );

    expect(groupAgentProfileTabOptions(options)).toEqual([
      { key: 'general', options: [permission, share] },
    ]);
  });
});

describe('getAgentProfileTab', () => {
  it('keeps the mail tab active on an opened message', () => {
    expect(getAgentProfileTab('/agent/agt_1/mail/msg_1')).toBe('mail');
  });

  it.each([
    ['/agent/agt_1/profile', 'profile'],
    ['/agent/agt_1/mail', 'mail'],
    ['/agent/agt_1/channel/slack', 'channel'],
    ['/acme/agent/agt_1/statistics/', 'statistics'],
    ['/_dangerous_local_dev_proxy/acme/agent/agt_1/share', 'share'],
    ['/agent/agt_1/self-evolving', 'self-evolving'],
    ['/acme/agent/agt_1/deliveries', 'deliveries'],
    ['/agent/agt_1/webhook', 'webhook'],
    ['/acme/agent/agt_1/inbox', 'inbox'],
    ['/acme/agent/agt_1/character', 'character'],
    ['/agent/agt_1/graph', 'graph'],
    ['/acme/agent/agt_1/knowledge/documents', 'knowledge'],
    ['/acme/agent/agt_1/permission', 'permission'],
    ['/acme/agent/agt_1/automations', 'automations'],
    ['/agent/agt_1/self-evolving/new', 'self-evolving'],
    ['/acme/agent/agt_1/self-evolving/dom_1/experience/les_1', 'self-evolving'],
  ])('maps %s to its tab', (pathname, tab) => {
    expect(getAgentProfileTab(pathname)).toBe(tab);
  });

  it.each([
    '/agent/agt_1',
    '/agent/agt_1/tpc_1',
    '/agent/agt_1/share/extra',
    '/agent/agt_1/self-evolving-x',
    '/settings/profile',
  ])('leaves %s outside the group', (pathname) => {
    expect(getAgentProfileTab(pathname)).toBeUndefined();
  });
});

describe('buildAgentProfileTabOptions', () => {
  it('lists the full group for a member who can configure the agent', () => {
    const options = buildAgentProfileTabOptions({
      active: 'profile',
      canConfigure: true,
      labels,
      mailSupported: false,
      selfLearningSupported: false,
      shareSupported: true,
      heterogeneous: false,
    });

    expect(options.map((option) => option.value)).toEqual([
      'profile',
      'character',
      'instruction',
      'knowledge',
      'engine',
      'environment',
      'tools',
      'skills',
      'credentials',
      'channel',
      'automations',
      'webhook',
      'statistics',
      'share',
    ]);
  });

  it('keeps configuration tabs when sharing is unsupported', () => {
    const options = buildAgentProfileTabOptions({
      active: 'profile',
      canConfigure: true,
      labels,
      mailSupported: false,
      selfLearningSupported: false,
      shareSupported: false,
      heterogeneous: false,
    });

    expect(options.map((option) => option.value)).toEqual([
      'profile',
      'character',
      'instruction',
      'knowledge',
      'engine',
      'environment',
      'tools',
      'skills',
      'credentials',
      'channel',
      'automations',
      'webhook',
      'statistics',
    ]);
  });

  it('drops the config tabs for a member without edit access', () => {
    const options = buildAgentProfileTabOptions({
      active: 'statistics',
      canConfigure: false,
      labels,
      mailSupported: false,
      selfLearningSupported: false,
      shareSupported: true,
      heterogeneous: false,
    });

    expect(options.map((option) => option.value)).toEqual(['automations', 'statistics']);
  });

  it('keeps the tab owned by the current page even when it is gated off', () => {
    const options = buildAgentProfileTabOptions({
      active: 'channel',
      canConfigure: false,
      labels,
      mailSupported: false,
      selfLearningSupported: false,
      shareSupported: false,
      heterogeneous: false,
    });

    expect(options.map((option) => option.value)).toEqual(['channel', 'automations', 'statistics']);
  });

  it('keeps share when it owns the current page even though it is gated off', () => {
    const options = buildAgentProfileTabOptions({
      active: 'share',
      canConfigure: false,
      labels,
      mailSupported: false,
      selfLearningSupported: false,
      shareSupported: false,
      heterogeneous: false,
    });

    expect(options.map((option) => option.value)).toEqual(['automations', 'statistics', 'share']);
  });

  it('lists mail after the profile only where it is supported', () => {
    const options = buildAgentProfileTabOptions({
      active: 'profile',
      canConfigure: true,
      labels,
      mailSupported: true,
      selfLearningSupported: false,
      shareSupported: false,
      heterogeneous: false,
    });

    expect(options.map((option) => option.value)).toEqual([
      'profile',
      'character',
      'instruction',
      'knowledge',
      'engine',
      'environment',
      'tools',
      'skills',
      'credentials',
      'mail',
      'channel',
      'automations',
      'webhook',
      'statistics',
    ]);
  });

  it('lists self-evolving only where it is supported, regardless of edit access', () => {
    const options = buildAgentProfileTabOptions({
      active: 'statistics',
      canConfigure: false,
      labels,
      mailSupported: false,
      selfLearningSupported: true,
      shareSupported: false,
      heterogeneous: false,
    });

    expect(options.map((option) => option.value)).toEqual([
      'automations',
      'self-evolving',
      'statistics',
    ]);
  });

  it('keeps self-evolving when it owns the current page even though it is gated off', () => {
    const options = buildAgentProfileTabOptions({
      active: 'self-evolving',
      canConfigure: false,
      labels,
      mailSupported: false,
      selfLearningSupported: false,
      shareSupported: false,
      heterogeneous: false,
    });

    expect(options.map((option) => option.value)).toEqual([
      'automations',
      'self-evolving',
      'statistics',
    ]);
  });

  it('lists deliveries between self-evolving and statistics where supported, regardless of edit access', () => {
    const options = buildAgentProfileTabOptions({
      active: 'statistics',
      canConfigure: false,
      deliveriesSupported: true,
      labels,
      mailSupported: false,
      selfLearningSupported: true,
      shareSupported: false,
      heterogeneous: false,
    });

    expect(options.map((option) => option.value)).toEqual([
      'automations',
      'self-evolving',
      'deliveries',
      'statistics',
    ]);
  });

  it('hides deliveries where the deployment does not record them', () => {
    const options = buildAgentProfileTabOptions({
      active: 'statistics',
      canConfigure: true,
      labels,
      mailSupported: false,
      selfLearningSupported: false,
      shareSupported: false,
      heterogeneous: false,
    });

    expect(options.map((option) => option.value)).not.toContain('deliveries');
  });

  it('drops mail for a member without edit access', () => {
    const options = buildAgentProfileTabOptions({
      active: 'statistics',
      canConfigure: false,
      labels,
      mailSupported: true,
      selfLearningSupported: false,
      shareSupported: false,
      heterogeneous: false,
    });

    expect(options.map((option) => option.value)).toEqual(['automations', 'statistics']);
  });
});

describe('instruction, knowledge, engine, environment, tools and skills tabs', () => {
  const base = {
    active: 'profile' as const,
    canConfigure: true,
    labels,
    mailSupported: false,
    selfLearningSupported: false,
    shareSupported: false,
  };

  it('leaves instruction, knowledge, tools and skills out, and adds environment, for agents that bring their own', () => {
    const options = buildAgentProfileTabOptions({ ...base, heterogeneous: true });

    expect(options.map((option) => option.value)).toEqual([
      'profile',
      'character',
      'engine',
      'environment',
      'channel',
      'automations',
      'webhook',
      'statistics',
    ]);
  });

  it('lists instruction for a heterogeneous agent its core instruction reaches', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      heterogeneous: true,
      instructionSupported: true,
    });

    expect(options.map((option) => option.value)).toEqual([
      'profile',
      'character',
      'instruction',
      'engine',
      'environment',
      'channel',
      'automations',
      'webhook',
      'statistics',
    ]);
  });

  it('gives a hosted agent its inbox instead of environment, mail, IM bots and statistics', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      heterogeneous: true,
      hosted: true,
      mailSupported: true,
    });

    expect(options.map((option) => option.value)).toEqual([
      'profile',
      'character',
      'engine',
      'inbox',
      'automations',
      'webhook',
    ]);
  });

  it('keeps mail, IM bots or statistics on a hosted agent only while it owns the current page', () => {
    for (const active of ['mail', 'channel', 'statistics'] as const) {
      const options = buildAgentProfileTabOptions({
        ...base,
        active,
        heterogeneous: true,
        hosted: true,
        mailSupported: true,
      });

      expect(options.map((option) => option.value)).toContain(active);
    }
  });

  it('keeps the inbox off every agent that is not hosted', () => {
    const options = buildAgentProfileTabOptions({ ...base, heterogeneous: true });

    expect(options.map((option) => option.value)).not.toContain('inbox');
  });

  it('keeps the inbox for a hosted agent only for members who can configure it', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'profile',
      canConfigure: false,
      heterogeneous: true,
      hosted: true,
    });

    expect(options.map((option) => option.value)).toEqual(['profile', 'automations']);
  });

  it('keeps tools when it owns the current page even if the agent has none', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'tools',
      heterogeneous: true,
    });

    expect(options.map((option) => option.value)).toContain('tools');
  });

  it('drops the configuration pages for a member without edit access', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'statistics',
      canConfigure: false,
      heterogeneous: false,
    });

    expect(options.map((option) => option.value)).toEqual(['automations', 'statistics']);
  });

  it.each([
    ['/agent/agt_1/engine', 'engine'],
    ['/agent/agt_1/environment', 'environment'],
    ['/acme/agent/agt_1/tools', 'tools'],
    ['/agent/agt_1/instruction', 'instruction'],
    ['/agent/agt_1/skills', 'skills'],
    ['/agent/agt_1/credentials', 'credentials'],
    ['/acme/agent/agt_1/credentials/', 'credentials'],
    ['/agent/agt_1/knowledge', 'knowledge'],
  ])('maps %s to its tab', (pathname, tab) => {
    expect(getAgentProfileTab(pathname)).toBe(tab);
  });
});

describe('groupAgentProfileTabOptions', () => {
  const option = (value: AgentProfileTab) => ({
    label: value,
    value,
  });

  it('keeps who-it-is on top, then capabilities, inbox, mail and IM bots under external connections, then growth', () => {
    const groups = groupAgentProfileTabOptions(
      (
        [
          'profile',
          'instruction',
          'knowledge',
          'engine',
          'environment',
          'tools',
          'skills',
          'credentials',
          'inbox',
          'mail',
          'channel',
          'self-evolving',
          'deliveries',
          'statistics',
          'share',
        ] as const
      ).map(option),
    );

    expect(groups.map((group) => [group.key, group.options.map((item) => item.value)])).toEqual([
      ['profile', ['profile']],
      ['shape', ['instruction', 'knowledge']],
      ['setup', ['engine', 'environment', 'tools', 'skills', 'credentials']],
      ['connections', ['inbox', 'mail', 'channel']],
      ['growth', ['self-evolving', 'deliveries', 'statistics']],
      ['general', ['share']],
    ]);
  });

  it('lists every tab in one untitled section when flat', () => {
    const groups = groupAgentProfileTabOptions(
      (['profile', 'character', 'engine', 'inbox'] as const).map(option),
      { flat: true },
    );

    expect(groups.map((group) => [group.key, group.options.map((item) => item.value)])).toEqual([
      ['general', ['profile', 'character', 'engine', 'inbox']],
    ]);
    expect(groupAgentProfileTabOptions([], { flat: true })).toEqual([]);
  });

  it('leaves out a group with nothing to open', () => {
    const groups = groupAgentProfileTabOptions([option('statistics')]);

    expect(groups.map((group) => group.key)).toEqual(['growth']);
  });
});

describe('webhook tab', () => {
  const base = {
    labels,
    mailSupported: false,
    selfLearningSupported: false,
    shareSupported: false,
    heterogeneous: false,
  };

  it('lists webhooks after automations, under Advanced, for an editor', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'profile',
      canConfigure: true,
    });
    const values = options.map((option) => option.value);
    expect(values.indexOf('webhook')).toBe(values.indexOf('automations') + 1);
    expect(
      groupAgentProfileTabOptions(options)
        .find((group) => group.key === 'advanced')
        ?.options.map((option) => option.value),
    ).toEqual(['automations', 'webhook']);
  });

  it('leaves webhooks out for a member who cannot edit', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'profile',
      canConfigure: false,
    });
    expect(options.map((option) => option.value)).not.toContain('webhook');
  });

  it('keeps the tab of the current page even when gated off', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'webhook',
      canConfigure: false,
    });
    expect(options.map((option) => option.value)).toContain('webhook');
  });
});

describe('automations tab', () => {
  const base = {
    labels,
    mailSupported: false,
    selfLearningSupported: false,
    shareSupported: false,
    heterogeneous: false,
  };

  it('lists the automations under Advanced, leaving identity to mail and IM bots', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'profile',
      canConfigure: true,
    });
    const groups = groupAgentProfileTabOptions(options);
    const tabsOf = (key: string) =>
      groups.find((group) => group.key === key)?.options.map((option) => option.value);

    expect(tabsOf('connections')).toEqual(['channel']);
    expect(tabsOf('advanced')).toEqual(['automations', 'webhook']);
  });

  it('shows the list to a member who cannot edit the agent too', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'statistics',
      canConfigure: false,
    });
    expect(options.map((option) => option.value)).toContain('automations');
  });
});

describe('permission tab', () => {
  const base = {
    labels,
    mailSupported: false,
    selfLearningSupported: false,
    shareSupported: true,
    heterogeneous: false,
  };

  it('sits with the general entries, before share, for a workspace agent', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'profile',
      canConfigure: true,
      permissionSupported: true,
    });

    expect(
      groupAgentProfileTabOptions(options)
        .find((group) => group.key === 'general')
        ?.options.map((option) => option.value),
    ).toEqual(['permission', 'share']);
  });

  it('leaves the tab out without a workspace or edit access', () => {
    for (const gate of [
      { canConfigure: true, permissionSupported: false },
      { canConfigure: false, permissionSupported: true },
    ])
      expect(
        buildAgentProfileTabOptions({ ...base, active: 'profile', ...gate }).map((o) => o.value),
      ).not.toContain('permission');
  });

  it('keeps the tab of the current page even when gated off', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'permission',
      canConfigure: false,
    });

    expect(options.map((option) => option.value)).toContain('permission');
  });
});

describe('character card and graph tabs', () => {
  const base = {
    labels,
    mailSupported: false,
    selfLearningSupported: false,
    shareSupported: false,
    heterogeneous: false,
  };

  it('puts the character card first under Shape', () => {
    const groups = groupAgentProfileTabOptions(
      buildAgentProfileTabOptions({
        ...base,
        active: 'profile',
        canConfigure: true,
      }),
    );

    expect(
      groups.find((group) => group.key === 'shape')?.options.map((option) => option.value),
    ).toEqual(['character', 'instruction', 'knowledge']);
  });

  it('lists the character card under Shape and graph last under Advanced', () => {
    const groups = groupAgentProfileTabOptions(
      buildAgentProfileTabOptions({
        ...base,
        active: 'profile',
        canConfigure: true,
        graphSupported: true,
      }),
    );
    const tabsOf = (key: string) =>
      groups.find((group) => group.key === key)?.options.map((option) => option.value);

    expect(tabsOf('shape')).toEqual(['character', 'instruction', 'knowledge']);
    expect(tabsOf('setup')).toEqual(['engine', 'environment', 'tools', 'skills', 'credentials']);
    expect(tabsOf('advanced')).toEqual(['automations', 'webhook', 'graph']);
    expect(groups.map((group) => group.key)).toEqual([
      'profile',
      'shape',
      'setup',
      'connections',
      'advanced',
      'growth',
    ]);
  });

  it('leaves graph out of Advanced when the graph option does not apply', () => {
    const groups = groupAgentProfileTabOptions(
      buildAgentProfileTabOptions({
        ...base,
        active: 'profile',
        canConfigure: true,
      }),
    );

    expect(
      groups.find((group) => group.key === 'advanced')?.options.map((option) => option.value),
    ).toEqual(['automations', 'webhook']);
  });

  it('keeps the character card for a heterogeneous agent', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'profile',
      canConfigure: true,
      heterogeneous: true,
    });

    expect(options.map((option) => option.value)).toContain('character');
  });

  it.each([
    ['character', { canConfigure: false }],
    ['graph', { canConfigure: false, graphSupported: true }],
    ['graph', { canConfigure: true, graphSupported: false }],
  ] as const)('leaves %s out when its gate is closed', (tab, gate) => {
    const options = buildAgentProfileTabOptions({ ...base, active: 'profile', ...gate });

    expect(options.map((option) => option.value)).not.toContain(tab);
  });

  it.each(['character', 'graph'] as const)('keeps %s on its own page when gated off', (active) => {
    const options = buildAgentProfileTabOptions({ ...base, active, canConfigure: false });

    expect(options.map((option) => option.value)).toContain(active);
  });
});

import { describe, expect, it } from 'vitest';

import {
  type AgentProfileTab,
  buildAgentProfileTabOptions,
  buildAgentProfileTabPath,
  getAgentProfileTab,
  groupAgentProfileTabOptions,
} from './tabOptions';

const labels = {
  'channel': 'tab.integration',
  'deliveries': 'tab.deliveries',
  'engine': 'tab.engine',
  'environment': 'tab.environment',
  'graph': 'agentTab.graph',
  'instruction': 'tab.instruction',
  'knowledge': 'tab.knowledge',
  'mail': 'tab.mail',
  'opening': 'agentTab.opening',
  'permission': 'permission.page.entry',
  'profile': 'tab.profile',
  'self-evolving': 'title',
  'share': 'share',
  'skills': 'tab.skills',
  'statistics': 'usageStats.title',
  'tools': 'tab.tools',
  'triggers': 'tab.triggers',
};

describe('buildAgentProfileTabPath', () => {
  it('builds the sub-route of the agent', () => {
    expect(buildAgentProfileTabPath('agt_1', 'statistics')).toBe('/agent/agt_1/statistics');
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
    ['/agent/agt_1/triggers', 'triggers'],
    ['/acme/agent/agt_1/opening', 'opening'],
    ['/agent/agt_1/graph', 'graph'],
    ['/acme/agent/agt_1/permission', 'permission'],
    ['/acme/agent/agt_1/triggers', 'triggers'],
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
      'instruction',
      'knowledge',
      'engine',
      'environment',
      'tools',
      'skills',
      'channel',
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
      'instruction',
      'knowledge',
      'engine',
      'environment',
      'tools',
      'skills',
      'channel',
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

    expect(options.map((option) => option.value)).toEqual(['statistics']);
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

    expect(options.map((option) => option.value)).toEqual(['channel', 'statistics']);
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

    expect(options.map((option) => option.value)).toEqual(['statistics', 'share']);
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
      'instruction',
      'knowledge',
      'engine',
      'environment',
      'tools',
      'skills',
      'mail',
      'channel',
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

    expect(options.map((option) => option.value)).toEqual(['self-evolving', 'statistics']);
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

    expect(options.map((option) => option.value)).toEqual(['self-evolving', 'statistics']);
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

    expect(options.map((option) => option.value)).toEqual(['statistics']);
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
      'engine',
      'environment',
      'channel',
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
      'instruction',
      'engine',
      'environment',
      'channel',
      'statistics',
    ]);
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

    expect(options.map((option) => option.value)).toEqual(['statistics']);
  });

  it.each([
    ['/agent/agt_1/engine', 'engine'],
    ['/agent/agt_1/environment', 'environment'],
    ['/acme/agent/agt_1/tools', 'tools'],
    ['/agent/agt_1/instruction', 'instruction'],
    ['/agent/agt_1/skills', 'skills'],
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

  it('keeps who-it-is on top, then capabilities, mail and IM bots under identity, then growth', () => {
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
      ['setup', ['engine', 'environment', 'tools', 'skills']],
      ['identity', ['mail', 'channel']],
      ['growth', ['self-evolving', 'deliveries', 'statistics']],
      ['general', ['share']],
    ]);
  });

  it('leaves out a group with nothing to open', () => {
    const groups = groupAgentProfileTabOptions([option('statistics')]);

    expect(groups.map((group) => group.key)).toEqual(['growth']);
  });
});

describe('triggers tab', () => {
  const base = {
    labels,
    mailSupported: false,
    selfLearningSupported: false,
    shareSupported: false,
    heterogeneous: false,
  };

  it('lists unified triggers after channels, under Advanced, leaving identity to mail and IM bots', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'profile',
      canConfigure: true,
      triggersSupported: true,
    });
    const values = options.map((option) => option.value);
    expect(values.indexOf('triggers')).toBe(values.indexOf('channel') + 1);
    const groups = groupAgentProfileTabOptions(options);
    const tabsOf = (key: string) =>
      groups.find((group) => group.key === key)?.options.map((option) => option.value);

    expect(tabsOf('identity')).toEqual(['channel']);
    expect(tabsOf('advanced')).toEqual(['triggers']);
  });

  it('shows the tab to a member who cannot edit the agent too', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'statistics',
      canConfigure: false,
      triggersSupported: true,
    });
    expect(options.map((option) => option.value)).toContain('triggers');
  });

  it('leaves the tab out while webhooks are off, except on its own page', () => {
    const off = { ...base, canConfigure: true };
    expect(
      buildAgentProfileTabOptions({ ...off, active: 'profile' }).map((option) => option.value),
    ).not.toContain('triggers');
    expect(
      buildAgentProfileTabOptions({ ...off, active: 'triggers' }).map((option) => option.value),
    ).toContain('triggers');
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

describe('opening and graph tabs', () => {
  const base = {
    labels,
    mailSupported: false,
    selfLearningSupported: false,
    shareSupported: false,
    heterogeneous: false,
  };

  it('lists opening under Shape and graph under its own Advanced section', () => {
    const groups = groupAgentProfileTabOptions(
      buildAgentProfileTabOptions({
        ...base,
        active: 'profile',
        canConfigure: true,
        graphSupported: true,
        openingSupported: true,
      }),
    );
    const tabsOf = (key: string) =>
      groups.find((group) => group.key === key)?.options.map((option) => option.value);

    expect(tabsOf('shape')).toEqual(['instruction', 'knowledge', 'opening']);
    expect(tabsOf('setup')).toEqual(['engine', 'environment', 'tools', 'skills']);
    expect(tabsOf('advanced')).toEqual(['graph']);
    expect(groups.map((group) => group.key)).toEqual([
      'profile',
      'shape',
      'setup',
      'identity',
      'advanced',
      'growth',
    ]);
  });

  it('drops the Advanced section when the graph option does not apply', () => {
    const groups = groupAgentProfileTabOptions(
      buildAgentProfileTabOptions({
        ...base,
        active: 'profile',
        canConfigure: true,
        openingSupported: true,
      }),
    );

    expect(groups.map((group) => group.key)).not.toContain('advanced');
  });

  it('keeps opening for a heterogeneous agent', () => {
    const options = buildAgentProfileTabOptions({
      ...base,
      active: 'profile',
      canConfigure: true,
      heterogeneous: true,
      openingSupported: true,
    });

    expect(options.map((option) => option.value)).toContain('opening');
  });

  it.each([
    ['opening', { canConfigure: false, openingSupported: true }],
    ['opening', { canConfigure: true, openingSupported: false }],
    ['graph', { canConfigure: false, graphSupported: true }],
    ['graph', { canConfigure: true, graphSupported: false }],
  ] as const)('leaves %s out when its gate is closed', (tab, gate) => {
    const options = buildAgentProfileTabOptions({ ...base, active: 'profile', ...gate });

    expect(options.map((option) => option.value)).not.toContain(tab);
  });

  it.each(['opening', 'graph'] as const)('keeps %s on its own page when gated off', (active) => {
    const options = buildAgentProfileTabOptions({ ...base, active, canConfigure: false });

    expect(options.map((option) => option.value)).toContain(active);
  });
});

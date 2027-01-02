import { beforeEach, describe, expect, it } from 'vitest';

import { memberTab, useGroupPanelStore } from './store';

const get = () => useGroupPanelStore.getState();

describe('group panel tabs', () => {
  beforeEach(() => useGroupPanelStore.setState(useGroupPanelStore.getInitialState(), true));

  it('adds a tab when something is opened and goes to its neighbour when it is closed', () => {
    get().openTab('profile');
    get().openTab(memberTab('agt_a'));
    expect(get()).toMatchObject({
      open: true,
      openTabs: ['flow', 'timeline', 'outputs', 'profile', 'member:agt_a'],
      tab: 'member:agt_a',
    });
    get().closeTab(memberTab('agt_a'));
    expect(get().tab).toBe('profile');
    get().closeTab('timeline');
    expect(get()).toMatchObject({ openTabs: ['flow', 'outputs', 'profile'], tab: 'profile' });
  });

  it('closes with its last tab and comes back with the flow', () => {
    get().openTab('flow');
    for (const tab of ['timeline', 'outputs', 'flow'] as const) get().closeTab(tab);
    expect(get().open).toBe(false);
    get().toggle();
    expect(get()).toMatchObject({ open: true, openTabs: ['flow'], tab: 'flow' });
  });

  it('brings a closed tab back for what it is asked to show', () => {
    get().closeTab('outputs');
    get().openOutput('msg_1');
    expect(get()).toMatchObject({ outputId: 'msg_1', tab: 'outputs' });
    expect(get().openTabs).toContain('outputs');
  });

  it('leaves a step when another tab is opened', () => {
    get().openStep('draft');
    expect(get()).toMatchObject({ stepId: 'draft', tab: 'flow' });
    get().openTab('timeline');
    expect(get().stepId).toBeUndefined();
  });

  it('does not remember people, who belong to one group', () => {
    get().openTab(memberTab('agt_a'));
    const saved = useGroupPanelStore.persist.getOptions().partialize!(get());
    expect(saved).toEqual({ flowView: 'list', openTabs: ['flow', 'timeline', 'outputs'] });
  });
});

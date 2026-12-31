/**
 * @vitest-environment happy-dom
 */
import type { BuiltinSkillManifest } from '@lobechat/types';
import { getDisabledPluginIds, setBuiltinPluginMode } from '@lobechat/types';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentSkillService } from '@/services/skill';

import { useToolStore } from '../../store';
import { bundledBuiltinSkills, initialBuiltinToolState } from './initialState';
import { listedImplicitSkillIds } from './projection';
import { builtinToolSelectors } from './selectors';

const provided: BuiltinSkillManifest = {
  contentPrivate: true,
  description: '',
  enabledByDefault: true,
  identifier: 'desk-app',
  name: 'Desk App',
  source: 'builtin',
};

describe('provided skills', () => {
  beforeEach(() => act(() => useToolStore.setState(initialBuiltinToolState)));
  afterEach(() => vi.restoreAllMocks());

  it('lists what the server provides after the bundled skills, which win a shared id', async () => {
    const bundled = bundledBuiltinSkills[0];
    vi.spyOn(agentSkillService, 'listProvided').mockResolvedValue([
      provided,
      { ...provided, identifier: bundled.identifier },
    ]);
    renderHook(() => useToolStore((s) => s.useFetchProvidedSkills)(true));

    await waitFor(() =>
      expect(builtinToolSelectors.installedBuiltinSkills(useToolStore.getState())).toEqual([
        ...bundledBuiltinSkills,
        provided,
      ]),
    );
  });

  it('is on for an auto agent, and off once that agent turns it off', () => {
    const skills = [...bundledBuiltinSkills, provided];
    expect(listedImplicitSkillIds(skills, {})).toEqual(skills.map((skill) => skill.identifier));
    expect(getDisabledPluginIds(setBuiltinPluginMode([], 'desk-app', 'disabled'))).toEqual([
      'desk-app',
    ]);
  });

  it('is not on by itself for a manual agent', () => {
    expect(
      listedImplicitSkillIds([...bundledBuiltinSkills, provided], { skillActivateMode: 'manual' }),
    ).toEqual([]);
  });
});

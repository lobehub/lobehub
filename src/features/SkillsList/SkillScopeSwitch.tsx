import { Segmented } from '@lobehub/ui';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';

/**
 * Whose skills a list shows: everything, the agent's own (its registry skills
 * and its document skills), or the rest (user library, project, device).
 */
export type SkillScope = 'agent' | 'all' | 'other';

/** Each surface that lists skills remembers its own choice. */
export type SkillScopeSurface = 'profile' | 'sidebar';

const SKILL_SCOPES = ['all', 'agent', 'other'] as const satisfies readonly SkillScope[];

// In memory only: the choice lasts for this app session and starts on "All" after a reload.
const useSkillScopeStore = create<{ scopes: Partial<Record<SkillScopeSurface, SkillScope>> }>(
  () => ({ scopes: {} }),
);

export const resetSkillScopes = () => useSkillScopeStore.setState({ scopes: {} });

export const useSkillScope = (surface: SkillScopeSurface) => {
  const scope = useSkillScopeStore((s) => s.scopes[surface]) ?? 'all';
  const setScope = useCallback(
    (next: SkillScope) =>
      useSkillScopeStore.setState((s) => ({ scopes: { ...s.scopes, [surface]: next } })),
    [surface],
  );
  return [scope, setScope] as const;
};

interface SkillScopeSwitchProps {
  /** Stretch across the container (the narrow sidebar). */
  block?: boolean;
  onChange: (scope: SkillScope) => void;
  value: SkillScope;
}

const SkillScopeSwitch = memo<SkillScopeSwitchProps>(({ block, onChange, value }) => {
  const { t } = useTranslation('chat');

  return (
    <Segmented
      block={block}
      size={'small'}
      value={value}
      options={SKILL_SCOPES.map((scope) => ({
        label: t(`skillScope.${scope}`),
        value: scope,
      }))}
      onChange={(next) => onChange(next as SkillScope)}
    />
  );
});

SkillScopeSwitch.displayName = 'SkillScopeSwitch';

export default SkillScopeSwitch;

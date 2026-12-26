'use client';

import { AGENT_SKILLS_IDENTIFIER_PREFIX } from '@lobechat/const';
import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import { type BuiltinInspectorProps } from '@lobechat/types';
import { SkillsIcon } from '@lobehub/ui/icons';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ActivateSkillParams, ActivateSkillSource, ActivateSkillState } from '../../../types';

type SkillLabelKey =
  | 'builtins.builtin-skills.apiName.activateAgentSkill'
  | 'builtins.builtin-skills.apiName.activateDeviceSkill'
  | 'builtins.builtin-skills.apiName.activateProjectSkill'
  | 'builtins.builtin-skills.apiName.activateSkill';

/**
 * Resolve the inspector label key. State-side `source` is the authority once the
 * tool result has streamed in; while args are still streaming we only have the
 * raw `name` to go on, so detect agent skills via the identifier prefix as a
 * best-effort fallback. Filesystem skills can't be inferred from the bare name
 * (no prefix), so they show "Activate Skill" until the result lands.
 */
const resolveLabelKey = (
  source: ActivateSkillSource | undefined,
  rawName: string | undefined,
): SkillLabelKey => {
  const effective: ActivateSkillSource =
    source ?? (rawName?.startsWith(AGENT_SKILLS_IDENTIFIER_PREFIX) ? 'agent' : 'builtin');

  switch (effective) {
    case 'agent': {
      return 'builtins.builtin-skills.apiName.activateAgentSkill';
    }
    case 'device': {
      return 'builtins.builtin-skills.apiName.activateDeviceSkill';
    }
    case 'project': {
      return 'builtins.builtin-skills.apiName.activateProjectSkill';
    }
    default: {
      return 'builtins.builtin-skills.apiName.activateSkill';
    }
  }
};

export const RunSkillInspector = memo<
  BuiltinInspectorProps<ActivateSkillParams, ActivateSkillState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const name = args?.name || partialArgs?.name;
  const displayName = pluginState?.title || pluginState?.name || name;
  const label = t(resolveLabelKey(pluginState?.source, name));

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={displayName}
      subjectIcon={<SkillsIcon size="1em" />}
      title={label}
    />
  );
});

RunSkillInspector.displayName = 'RunSkillInspector';

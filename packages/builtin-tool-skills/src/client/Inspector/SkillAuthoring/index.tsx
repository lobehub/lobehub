'use client';

import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type AgentSkillWriteState,
  type CreateSkillArgs,
  type GetSkillArgs,
  type GetSkillState,
  type ListSkillsArgs,
  type ListSkillsState,
  SkillsApiName,
  type UpdateSkillArgs,
} from '../../../types';
import { SkillInspector } from './SkillInspector';

const isBusy = (props: { isArgumentsStreaming?: boolean; isLoading?: boolean }) =>
  Boolean(props.isArgumentsStreaming || props.isLoading);

export const ListSkillsInspector = memo<BuiltinInspectorProps<ListSkillsArgs, ListSkillsState>>(
  (props) => {
    const { t } = useTranslation('plugin');
    const count = props.pluginState?.skills?.length;

    return (
      <SkillInspector
        label={t('builtins.builtin-skills.apiName.listSkills')}
        loading={isBusy(props)}
        meta={
          typeof count === 'number'
            ? t('builtins.builtin-skills.inspector.skillCount', { count })
            : undefined
        }
      />
    );
  },
);
ListSkillsInspector.displayName = 'ListSkillsInspector';

export const GetSkillInspector = memo<BuiltinInspectorProps<GetSkillArgs, GetSkillState>>(
  (props) => {
    const { t } = useTranslation('plugin');
    const version = props.pluginState?.version;

    return (
      <SkillInspector
        label={t('builtins.builtin-skills.apiName.getSkill')}
        loading={isBusy(props)}
        meta={version ? t('builtins.builtin-skills.inspector.version', { version }) : undefined}
        skillName={
          props.pluginState?.name || props.args?.name || props.partialArgs?.name || undefined
        }
      />
    );
  },
);
GetSkillInspector.displayName = 'GetSkillInspector';

export const CreateSkillInspector = memo<
  BuiltinInspectorProps<CreateSkillArgs, AgentSkillWriteState>
>((props) => {
  const { t } = useTranslation('plugin');
  const files = props.pluginState?.files ?? props.args?.files ?? props.partialArgs?.files;

  return (
    <SkillInspector
      label={t('builtins.builtin-skills.apiName.createSkill')}
      loading={isBusy(props)}
      skillName={props.pluginState?.name || props.args?.name || props.partialArgs?.name}
      meta={
        Array.isArray(files) && files.length > 0
          ? t('builtins.builtin-skills.inspector.fileCount', { count: files.length })
          : undefined
      }
    />
  );
});
CreateSkillInspector.displayName = 'CreateSkillInspector';

export const UpdateSkillInspector = memo<
  BuiltinInspectorProps<UpdateSkillArgs, AgentSkillWriteState>
>((props) => {
  const { t } = useTranslation('plugin');
  const version = props.pluginState?.version;

  return (
    <SkillInspector
      label={t('builtins.builtin-skills.apiName.updateSkill')}
      loading={isBusy(props)}
      meta={version ? t('builtins.builtin-skills.inspector.version', { version }) : undefined}
      skillName={props.pluginState?.name || props.args?.name || props.partialArgs?.name}
    />
  );
});
UpdateSkillInspector.displayName = 'UpdateSkillInspector';

export const SkillAuthoringInspectors: Record<string, BuiltinInspector> = {
  [SkillsApiName.createSkill]: CreateSkillInspector as BuiltinInspector,
  [SkillsApiName.getSkill]: GetSkillInspector as BuiltinInspector,
  [SkillsApiName.listSkills]: ListSkillsInspector as BuiltinInspector,
  [SkillsApiName.updateSkill]: UpdateSkillInspector as BuiltinInspector,
};

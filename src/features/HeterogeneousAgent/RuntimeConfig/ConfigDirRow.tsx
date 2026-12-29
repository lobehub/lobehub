'use client';

import type { HeterogeneousProviderConfig } from '@lobechat/types';
import { Button, CopyButton, Flexbox, Icon, Input, Tag, Text } from '@lobehub/ui';
import { Form } from '@lobehub/ui/form';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CheckIcon, PencilIcon, RotateCcwIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { buildNextConfigDirEnv, type ConfigDirSpec } from './runtimeEnv';

const styles = stylex.create({
  editor: {
    paddingBlockEnd: 16,
  },
  input: {
    flex: '1',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    minWidth: 180,
  },
  path: {
    color: cssVar.colorText,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 13,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

interface ConfigDirRowProps {
  canEdit: boolean;
  divider?: boolean;
  isCodingPlan: boolean;
  onEnvChange: (env: Record<string, string>) => Promise<void>;
  provider: HeterogeneousProviderConfig;
  spec: ConfigDirSpec;
}

/** Config directory (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`); its editor opens below the row. */
const ConfigDirRow = ({
  canEdit,
  divider,
  isCodingPlan,
  onEnvChange,
  provider,
  spec,
}: ConfigDirRowProps) => {
  const { t } = useTranslation(['setting', 'common']);
  const customDir = provider.env?.[spec.envKey]?.trim() ?? '';
  const currentDir = customDir || spec.defaultPath;

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  const commit = async (nextRaw: string) => {
    if (!canEdit || saving) return;
    const { changed, env } = buildNextConfigDirEnv({
      currentEnv: provider.env ?? {},
      nextRaw,
      providerType: provider.type,
    });
    if (!changed) {
      setEditing(false);
      return;
    }

    setSaving(true);
    try {
      await onEnvChange(env);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Form.Field
        divider={divider}
        label={t('settingAgent.envPage.configDir.title')}
        layout={'horizontal'}
        desc={
          isCodingPlan
            ? t('settingAgent.envPage.configDir.codingPlanHint')
            : t('settingAgent.engine.configDir.desc', { key: spec.envKey })
        }
      >
        {editing ? null : (
          <Flexbox horizontal align={'center'} gap={8} style={{ maxWidth: '100%', minWidth: 0 }}>
            <span title={currentDir} {...stylex.props(styles.path)}>
              {currentDir}
            </span>
            {!customDir && (
              <Tag size={'small'}>{t('settingAgent.envPage.configDir.defaultTag')}</Tag>
            )}
            <CopyButton content={currentDir} size={'small'} />
            {canEdit && (
              <Button
                icon={<Icon icon={PencilIcon} />}
                size={'small'}
                onClick={() => {
                  setDraft(customDir);
                  setEditing(true);
                }}
              >
                {t('settingAgent.envPage.configDir.edit')}
              </Button>
            )}
          </Flexbox>
        )}
      </Form.Field>
      {editing && (
        <Flexbox gap={8} {...stylex.props(styles.editor)}>
          <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
            <Input
              autoFocus
              aria-label={t('settingAgent.envPage.configDir.title')}
              disabled={saving}
              placeholder={spec.defaultPath}
              size={'small'}
              value={draft}
              {...stylex.props(styles.input)}
              onChange={(e) => setDraft(e.target.value)}
              onPressEnter={() => void commit(draft)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setEditing(false);
              }}
            />
            <Button
              icon={<Icon icon={CheckIcon} />}
              loading={saving}
              size={'small'}
              variant={'primary'}
              onClick={() => void commit(draft)}
            >
              {t('common:save')}
            </Button>
            {customDir && (
              <Button
                disabled={saving}
                icon={<Icon icon={RotateCcwIcon} />}
                size={'small'}
                onClick={() => void commit('')}
              >
                {t('settingAgent.envPage.configDir.resetDefault')}
              </Button>
            )}
            <Button
              disabled={saving}
              size={'small'}
              variant={'text'}
              onClick={() => setEditing(false)}
            >
              {t('common:cancel')}
            </Button>
          </Flexbox>
          <Text fontSize={12} type={'secondary'}>
            {t('settingAgent.envPage.configDir.editHint', { defaultPath: spec.defaultPath })}
          </Text>
        </Flexbox>
      )}
    </>
  );
};

export default ConfigDirRow;

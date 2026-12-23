'use client';

import { isSecretEnvKey } from '@lobechat/heterogeneous-agents';
import type { HeterogeneousProviderConfig } from '@lobechat/types';
import { ActionIcon, Button, CopyButton, Flexbox, Icon, Input, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  FolderCogIcon,
  KeyRoundIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { densityTokens } from '@/styles/density.stylex';

import {
  buildNextConfigDirEnv,
  CODING_PLAN_MANAGED_ENV,
  CONFIG_DIR_SPECS,
  extractCustomEnvEntries,
  stripUndefinedEnv,
  validateCustomEnvEntry,
} from './deviceConfigEnv';

const styles = stylex.create({
  code: {
    color: cssVar.colorText,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 13,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  codeSubtle: {
    color: cssVar.colorTextTertiary,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 11,
  },
  envKey: {
    color: cssVar.colorText,
    flexShrink: 0,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    fontWeight: 500,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    width: {
      '@container (max-width: 560px)': 124,
      'default': 176,
    },
  },
  envList: {
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: 1,
    overflow: 'hidden',
  },
  envRow: {
    alignItems: 'center',
    borderBlockStartColor: { ':not(:first-child)': cssVar.colorBorderSecondary, 'default': null },
    borderBlockStartStyle: { ':not(:first-child)': 'solid', 'default': null },
    borderBlockStartWidth: { ':not(:first-child)': 1, 'default': null },
    display: 'flex',
    gap: 10,
    minHeight: 36,
    paddingBlock: 6,
    paddingInline: 10,
  },
  envValue: {
    color: cssVar.colorTextSecondary,
    flex: '1',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  inputDir: {
    flex: '1',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    minWidth: 180,
  },
  inputEnvKey: {
    flex: '1',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    minWidth: 120,
  },
  inputEnvValue: {
    flex: '2',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    minWidth: 160,
  },
  labelCol: {
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
    gap: 2,
    width: {
      '@container (max-width: 560px)': '100%',
      'default': 124,
    },
  },
  section: {
    borderBlockStartColor: { ':not(:first-child)': cssVar.colorBorderSecondary, 'default': null },
    borderBlockStartStyle: { ':not(:first-child)': 'solid', 'default': null },
    borderBlockStartWidth: { ':not(:first-child)': 1, 'default': null },
    display: 'flex',
    flexDirection: {
      '@container (max-width: 560px)': 'column',
      'default': 'row',
    },
    gap: {
      '@container (max-width: 560px)': 8,
      'default': 16,
    },
    paddingBlock: 14,
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
});

export interface DeviceConfigSectionsProps {
  canEdit: boolean;
  /** Whether the selected device is a Coding Plan managed machine. */
  isCodingPlan: boolean;
  onEnvChange?: (env: Record<string, string>) => Promise<void> | void;
  provider: HeterogeneousProviderConfig;
}

/**
 * Config directory (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`) and custom environment
 * variable rows. The config belongs to the agent, not to one machine, so the
 * rows stay one line each until opened.
 */
const DeviceConfigSections = ({
  canEdit,
  isCodingPlan,
  onEnvChange,
  provider,
}: DeviceConfigSectionsProps) => {
  const { t } = useTranslation(['setting', 'common']);
  const currentEnv = provider.env ?? {};
  const configDirSpec = CONFIG_DIR_SPECS[provider.type];
  const customConfigDir = configDirSpec ? (currentEnv[configDirSpec.envKey]?.trim() ?? '') : '';

  const [editingDir, setEditingDir] = useState(false);
  const [dirDraft, setDirDraft] = useState(customConfigDir);
  const [savingDir, setSavingDir] = useState(false);

  const [envExpanded, setEnvExpanded] = useState(false);
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [addingEnv, setAddingEnv] = useState(false);
  const [envKeyDraft, setEnvKeyDraft] = useState('');
  const [envValueDraft, setEnvValueDraft] = useState('');
  const [envError, setEnvError] = useState<string | null>(null);
  const [savingEnv, setSavingEnv] = useState(false);

  const managedKeys = isCodingPlan ? (CODING_PLAN_MANAGED_ENV[provider.type] ?? []) : [];
  const customEnvEntries = extractCustomEnvEntries({
    env: currentEnv,
    isCodingPlan,
    providerType: provider.type,
  });

  const commitConfigDir = async (nextRaw: string) => {
    if (!configDirSpec || !canEdit || !onEnvChange || savingDir) return;
    const { changed, env } = buildNextConfigDirEnv({
      currentEnv,
      nextRaw,
      providerType: provider.type,
    });
    if (!changed) {
      setEditingDir(false);
      return;
    }

    setSavingDir(true);
    try {
      await onEnvChange(env);
      setEditingDir(false);
    } finally {
      setSavingDir(false);
    }
  };

  const openAddEnv = () => {
    setEditingKey(null);
    setEnvKeyDraft('');
    setEnvValueDraft('');
    setEnvError(null);
    setAddingEnv(true);
    setEnvExpanded(true);
  };

  const openEditEnv = (key: string, value: string) => {
    setAddingEnv(false);
    setEditingKey(key);
    setEnvKeyDraft(key);
    setEnvValueDraft(value);
    setEnvError(null);
  };

  const cancelEnvEdit = () => {
    setAddingEnv(false);
    setEditingKey(null);
    setEnvKeyDraft('');
    setEnvValueDraft('');
    setEnvError(null);
  };

  const commitEnv = async () => {
    if (!canEdit || !onEnvChange || savingEnv) return;
    const validation = validateCustomEnvEntry({
      isCodingPlan,
      key: envKeyDraft,
      providerType: provider.type,
      value: envValueDraft,
    });
    if (validation) {
      switch (validation.code) {
        case 'emptyKey': {
          setEnvError(t('settingAgent.envPage.envVars.errorEmptyKey'));
          return;
        }
        case 'emptyValue': {
          setEnvError(t('settingAgent.envPage.envVars.errorEmptyValue'));
          return;
        }
        case 'invalidKey': {
          setEnvError(t('settingAgent.envPage.envVars.errorInvalidKey'));
          return;
        }
        case 'useConfigDir': {
          setEnvError(t('settingAgent.envPage.envVars.errorUseConfigDir', { key: validation.key }));
          return;
        }
        case 'managedByPlan': {
          setEnvError(
            t('settingAgent.envPage.envVars.errorManagedByPlan', { key: validation.key }),
          );
          return;
        }
        case 'reservedKey': {
          setEnvError(t('settingAgent.envPage.envVars.errorReservedKey', { key: validation.key }));
          return;
        }
      }
    }

    const key = envKeyDraft.trim();
    const value = envValueDraft.trim();
    const nextEnv = stripUndefinedEnv(currentEnv);
    if (editingKey && editingKey !== key) delete nextEnv[editingKey];
    nextEnv[key] = value;

    setSavingEnv(true);
    try {
      await onEnvChange(nextEnv);
      cancelEnvEdit();
    } finally {
      setSavingEnv(false);
    }
  };

  const deleteEnv = async (key: string) => {
    if (!canEdit || !onEnvChange || savingEnv) return;
    const nextEnv = stripUndefinedEnv(currentEnv);
    delete nextEnv[key];
    setSavingEnv(true);
    try {
      await onEnvChange(nextEnv);
      if (editingKey === key) cancelEnvEdit();
    } finally {
      setSavingEnv(false);
    }
  };

  const toggleReveal = (key: string) => {
    setRevealedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const totalEnvCount = customEnvEntries.length + managedKeys.length;
  const editable = canEdit && Boolean(onEnvChange);

  return (
    <>
      {configDirSpec && (
        <div {...stylex.props(styles.section)}>
          <div {...stylex.props(styles.labelCol)}>
            <Flexbox horizontal align={'center'} gap={6}>
              <Icon icon={FolderCogIcon} style={{ color: cssVar.colorTextTertiary }} />
              <Text fontSize={13} weight={500}>
                {t('settingAgent.envPage.configDir.title')}
              </Text>
            </Flexbox>
            <span {...stylex.props(styles.codeSubtle)}>{configDirSpec.envKey}</span>
          </div>

          <Flexbox flex={1} gap={6} style={{ minWidth: 0 }}>
            {editingDir ? (
              <Flexbox gap={8}>
                <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
                  <Input
                    autoFocus
                    disabled={savingDir}
                    placeholder={configDirSpec.defaultPath}
                    size={'small'}
                    value={dirDraft}
                    {...stylex.props(styles.inputDir)}
                    onChange={(e) => setDirDraft(e.target.value)}
                    onPressEnter={() => void commitConfigDir(dirDraft)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setDirDraft(customConfigDir);
                        setEditingDir(false);
                      }
                    }}
                  />
                  <Button
                    icon={<Icon icon={CheckIcon} />}
                    loading={savingDir}
                    size={'small'}
                    variant={'primary'}
                    onClick={() => void commitConfigDir(dirDraft)}
                  >
                    {t('common:save')}
                  </Button>
                  {customConfigDir && (
                    <Button
                      disabled={savingDir}
                      icon={<Icon icon={RotateCcwIcon} />}
                      size={'small'}
                      onClick={() => void commitConfigDir('')}
                    >
                      {t('settingAgent.envPage.configDir.resetDefault')}
                    </Button>
                  )}
                  <Button
                    disabled={savingDir}
                    size={'small'}
                    variant={'text'}
                    onClick={() => {
                      setDirDraft(customConfigDir);
                      setEditingDir(false);
                    }}
                  >
                    {t('common:cancel')}
                  </Button>
                </Flexbox>
                <Text fontSize={12} type={'secondary'}>
                  {t('settingAgent.envPage.configDir.editHint', {
                    defaultPath: configDirSpec.defaultPath,
                  })}
                </Text>
              </Flexbox>
            ) : (
              <>
                <Flexbox
                  horizontal
                  align={'center'}
                  gap={8}
                  justify={'space-between'}
                  wrap={'wrap'}
                >
                  <Flexbox horizontal align={'center'} gap={8} style={{ flex: 1, minWidth: 0 }}>
                    <span
                      title={customConfigDir || configDirSpec.defaultPath}
                      {...stylex.props(styles.code)}
                    >
                      {customConfigDir || configDirSpec.defaultPath}
                    </span>
                    {!customConfigDir && (
                      <Tag size={'small'}>{t('settingAgent.envPage.configDir.defaultTag')}</Tag>
                    )}
                  </Flexbox>
                  <Flexbox horizontal align={'center'} gap={4} style={{ flexShrink: 0 }}>
                    <CopyButton
                      content={customConfigDir || configDirSpec.defaultPath}
                      size={'small'}
                    />
                    {editable && (
                      <Button
                        icon={<Icon icon={PencilIcon} />}
                        size={'small'}
                        onClick={() => {
                          setDirDraft(customConfigDir);
                          setEditingDir(true);
                        }}
                      >
                        {t('settingAgent.envPage.configDir.edit')}
                      </Button>
                    )}
                  </Flexbox>
                </Flexbox>
                {isCodingPlan ? (
                  <Text fontSize={12} type={'secondary'}>
                    {t('settingAgent.envPage.configDir.codingPlanHint')}
                  </Text>
                ) : null}
              </>
            )}
          </Flexbox>
        </div>
      )}

      <div {...stylex.props(styles.section)}>
        <div {...stylex.props(styles.labelCol)}>
          <Flexbox horizontal align={'center'} gap={6}>
            <Icon icon={KeyRoundIcon} style={{ color: cssVar.colorTextTertiary }} />
            <Text fontSize={13} weight={500}>
              {t('settingAgent.envPage.envVars.title')}
            </Text>
          </Flexbox>
        </div>

        <Flexbox flex={1} gap={8} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} wrap={'wrap'}>
            <Text fontSize={13} type={'secondary'}>
              {totalEnvCount === 0
                ? t('settingAgent.envPage.envVars.emptyCount')
                : managedKeys.length > 0
                  ? t('settingAgent.envPage.envVars.countWithReadonly', {
                      count: totalEnvCount,
                      readonlyCount: managedKeys.length,
                    })
                  : t('settingAgent.envPage.envVars.count', { count: totalEnvCount })}
            </Text>
            <Flexbox horizontal align={'center'} gap={4}>
              {totalEnvCount > 0 && (
                <Button
                  aria-expanded={envExpanded}
                  size={'small'}
                  variant={'text'}
                  onClick={() => {
                    if (envExpanded) cancelEnvEdit();
                    setEnvExpanded(!envExpanded);
                  }}
                >
                  {t(
                    envExpanded
                      ? 'settingAgent.envPage.envVars.collapse'
                      : 'settingAgent.envPage.envVars.expand',
                  )}
                </Button>
              )}
              {editable && !addingEnv && (
                <Button icon={<Icon icon={PlusIcon} />} size={'small'} onClick={openAddEnv}>
                  {t('settingAgent.envPage.envVars.add')}
                </Button>
              )}
            </Flexbox>
          </Flexbox>
          {envExpanded && (managedKeys.length > 0 || customEnvEntries.length > 0) && (
            <div {...stylex.props(styles.envList)}>
              {managedKeys.map((key) => (
                <div key={key} {...stylex.props(styles.envRow)}>
                  <span title={key} {...stylex.props(styles.envKey)}>
                    {key}
                  </span>
                  <span {...stylex.props(styles.envValue)}>
                    {isSecretEnvKey(key)
                      ? '••••••••'
                      : t('settingAgent.envPage.envVars.injectedByPlan')}
                  </span>
                  <Tag
                    color={'purple'}
                    icon={<Icon icon={LockIcon} />}
                    size={'small'}
                    style={{ flexShrink: 0, marginInlineEnd: 0 }}
                  >
                    {t('settingAgent.envPage.envVars.planProvided')}
                  </Tag>
                </div>
              ))}

              {customEnvEntries.map(([key, value]) => {
                const isEditing = editingKey === key;
                const secret = isSecretEnvKey(key);
                const revealed = Boolean(revealedKeys[key]);

                if (isEditing) {
                  return (
                    <Flexbox gap={6} key={key} padding={8}>
                      <Flexbox horizontal align={'center'} gap={6} wrap={'wrap'}>
                        <Input
                          disabled={savingEnv}
                          placeholder={t('settingAgent.envPage.envVars.keyPlaceholder')}
                          size={'small'}
                          value={envKeyDraft}
                          {...stylex.props(styles.inputEnvKey)}
                          onPressEnter={() => void commitEnv()}
                          onChange={(e) => {
                            setEnvKeyDraft(e.target.value);
                            setEnvError(null);
                          }}
                        />
                        <Input
                          autoFocus
                          disabled={savingEnv}
                          placeholder={t('settingAgent.envPage.envVars.valuePlaceholder')}
                          size={'small'}
                          type={isSecretEnvKey(envKeyDraft) ? 'password' : 'text'}
                          value={envValueDraft}
                          {...stylex.props(styles.inputEnvValue)}
                          onPressEnter={() => void commitEnv()}
                          onChange={(e) => {
                            setEnvValueDraft(e.target.value);
                            setEnvError(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') cancelEnvEdit();
                          }}
                        />
                        <ActionIcon
                          icon={CheckIcon}
                          loading={savingEnv}
                          size={'small'}
                          title={t('common:save')}
                          onClick={() => void commitEnv()}
                        />
                        <ActionIcon
                          disabled={savingEnv}
                          icon={XIcon}
                          size={'small'}
                          title={t('common:cancel')}
                          onClick={cancelEnvEdit}
                        />
                      </Flexbox>
                      {envError && (
                        <Text fontSize={12} type={'danger'}>
                          {envError}
                        </Text>
                      )}
                    </Flexbox>
                  );
                }

                return (
                  <div key={key} {...stylex.props(styles.envRow)}>
                    <span title={key} {...stylex.props(styles.envKey)}>
                      {key}
                    </span>
                    <Flexbox horizontal align={'center'} flex={1} gap={4} style={{ minWidth: 0 }}>
                      <span
                        title={secret && !revealed ? undefined : value}
                        {...stylex.props(styles.envValue)}
                      >
                        {secret && !revealed ? '••••••••' : value}
                      </span>
                      {secret && (
                        <ActionIcon
                          icon={revealed ? EyeOffIcon : EyeIcon}
                          size={'small'}
                          title={t(
                            revealed
                              ? 'settingAgent.envPage.envVars.hideValue'
                              : 'settingAgent.envPage.envVars.showValue',
                          )}
                          onClick={() => toggleReveal(key)}
                        />
                      )}
                    </Flexbox>
                    <Flexbox horizontal align={'center'} gap={4} style={{ flexShrink: 0 }}>
                      {secret && (
                        <Tag size={'small'} style={{ marginInlineEnd: 0 }}>
                          {t('settingAgent.envPage.envVars.secretTag')}
                        </Tag>
                      )}
                      {editable && (
                        <>
                          <ActionIcon
                            disabled={savingEnv}
                            icon={PencilIcon}
                            size={'small'}
                            title={t('common:edit')}
                            onClick={() => openEditEnv(key, value)}
                          />
                          <ActionIcon
                            disabled={savingEnv}
                            icon={Trash2Icon}
                            size={'small'}
                            title={t('common:delete')}
                            onClick={() => void deleteEnv(key)}
                          />
                        </>
                      )}
                    </Flexbox>
                  </div>
                );
              })}
            </div>
          )}

          {addingEnv && (
            <Flexbox gap={6}>
              <Flexbox horizontal align={'center'} gap={6} wrap={'wrap'}>
                <Input
                  autoFocus
                  disabled={savingEnv}
                  placeholder={t('settingAgent.envPage.envVars.keyPlaceholder')}
                  size={'small'}
                  value={envKeyDraft}
                  {...stylex.props(styles.inputEnvKey)}
                  onPressEnter={() => void commitEnv()}
                  onChange={(e) => {
                    setEnvKeyDraft(e.target.value);
                    setEnvError(null);
                  }}
                />
                <Input
                  disabled={savingEnv}
                  placeholder={t('settingAgent.envPage.envVars.valuePlaceholder')}
                  size={'small'}
                  type={isSecretEnvKey(envKeyDraft) ? 'password' : 'text'}
                  value={envValueDraft}
                  {...stylex.props(styles.inputEnvValue)}
                  onPressEnter={() => void commitEnv()}
                  onChange={(e) => {
                    setEnvValueDraft(e.target.value);
                    setEnvError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') cancelEnvEdit();
                  }}
                />
                <Button
                  icon={<Icon icon={CheckIcon} />}
                  loading={savingEnv}
                  size={'small'}
                  variant={'primary'}
                  onClick={() => void commitEnv()}
                >
                  {t('common:save')}
                </Button>
                <Button
                  disabled={savingEnv}
                  size={'small'}
                  variant={'text'}
                  onClick={cancelEnvEdit}
                >
                  {t('common:cancel')}
                </Button>
              </Flexbox>
              {envError && (
                <Text fontSize={12} type={'danger'}>
                  {envError}
                </Text>
              )}
            </Flexbox>
          )}

          {envExpanded && editable && (
            <Text fontSize={12} type={'secondary'}>
              {t('settingAgent.envPage.envVars.effectOnNextRun')}
            </Text>
          )}
        </Flexbox>
      </div>
    </>
  );
};

export default DeviceConfigSections;

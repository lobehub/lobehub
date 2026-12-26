'use client';

import { HETEROGENEOUS_TYPE_LABELS, isSecretEnvKey } from '@lobechat/heterogeneous-agents';
import type { HeterogeneousProviderConfig } from '@lobechat/types';
import { ActionIcon, Button, Flexbox, Icon, Input, Tag, Text } from '@lobehub/ui';
import { Form } from '@lobehub/ui/form';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  CODING_PLAN_MANAGED_ENV,
  type EnvEntryValidationError,
  extractCustomEnvEntries,
  stripUndefinedEnv,
  validateCustomEnvEntry,
} from './runtimeEnv';

const styles = stylex.create({
  inputKey: {
    flex: '1',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    minWidth: 120,
  },
  inputValue: {
    flex: '2',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    minWidth: 160,
  },
  key: {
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
  list: {
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: 1,
    overflow: 'hidden',
  },
  panel: {
    containerType: 'inline-size',
    paddingBlockEnd: 16,
  },
  row: {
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
  value: {
    color: cssVar.colorTextSecondary,
    flex: '1',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

const ERROR_KEYS = {
  emptyKey: 'settingAgent.envPage.envVars.errorEmptyKey',
  emptyValue: 'settingAgent.envPage.envVars.errorEmptyValue',
  invalidKey: 'settingAgent.envPage.envVars.errorInvalidKey',
  managedByPlan: 'settingAgent.envPage.envVars.errorManagedByPlan',
  reservedKey: 'settingAgent.envPage.envVars.errorReservedKey',
  useConfigDir: 'settingAgent.envPage.envVars.errorUseConfigDir',
} as const satisfies Record<EnvEntryValidationError['code'], string>;

interface EnvEntryFormProps {
  /** The entry being edited; absent when adding one. */
  entry?: { key: string; value: string };
  onCancel: () => void;
  onSave: (key: string, value: string) => Promise<void>;
  saving: boolean;
  validate: (key: string, value: string) => EnvEntryValidationError | null;
}

const EnvEntryForm = ({ entry, onCancel, onSave, saving, validate }: EnvEntryFormProps) => {
  const { t } = useTranslation(['setting', 'common']);
  const [key, setKey] = useState(entry?.key ?? '');
  const [value, setValue] = useState(entry?.value ?? '');
  const [error, setError] = useState<EnvEntryValidationError | null>(null);

  const submit = async () => {
    if (saving) return;
    const invalid = validate(key, value);
    setError(invalid);
    if (!invalid) await onSave(key.trim(), value.trim());
  };

  const cancelOnEscape = (e: { key: string }) => {
    if (e.key === 'Escape') onCancel();
  };

  return (
    <Flexbox gap={6}>
      <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
        <Input
          autoFocus={!entry}
          disabled={saving}
          placeholder={t('settingAgent.envPage.envVars.keyPlaceholder')}
          size={'small'}
          value={key}
          {...stylex.props(styles.inputKey)}
          onKeyDown={cancelOnEscape}
          onPressEnter={() => void submit()}
          onChange={(e) => {
            setKey(e.target.value);
            setError(null);
          }}
        />
        <Input
          autoFocus={!!entry}
          disabled={saving}
          placeholder={t('settingAgent.envPage.envVars.valuePlaceholder')}
          size={'small'}
          type={isSecretEnvKey(key) ? 'password' : 'text'}
          value={value}
          {...stylex.props(styles.inputValue)}
          onKeyDown={cancelOnEscape}
          onPressEnter={() => void submit()}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
        />
        <Button
          icon={<Icon icon={CheckIcon} />}
          loading={saving}
          size={'small'}
          variant={'primary'}
          onClick={() => void submit()}
        >
          {t('common:save')}
        </Button>
        <Button disabled={saving} size={'small'} variant={'text'} onClick={onCancel}>
          {t('common:cancel')}
        </Button>
      </Flexbox>
      {error && (
        <Text fontSize={12} type={'danger'}>
          {t(ERROR_KEYS[error.code], { key: 'key' in error ? error.key : undefined })}
        </Text>
      )}
    </Flexbox>
  );
};

interface EnvVarsRowProps {
  canEdit: boolean;
  divider?: boolean;
  isCodingPlan: boolean;
  isShared: boolean;
  onEnvChange: (env: Record<string, string>) => Promise<void>;
  provider: HeterogeneousProviderConfig;
}

/** Custom environment variables: one summary row, with the list and its editor below it. */
const EnvVarsRow = ({
  canEdit,
  divider,
  isCodingPlan,
  isShared,
  onEnvChange,
  provider,
}: EnvVarsRowProps) => {
  const { t } = useTranslation(['setting', 'common']);
  const currentEnv = provider.env ?? {};

  const [expanded, setExpanded] = useState(false);
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  /** The entry whose form is open: an existing key, or `true` for a new one. */
  const [editing, setEditing] = useState<string | true>();
  const [saving, setSaving] = useState(false);

  const managedKeys = isCodingPlan ? (CODING_PLAN_MANAGED_ENV[provider.type] ?? []) : [];
  const customEntries = extractCustomEnvEntries({
    env: currentEnv,
    isCodingPlan,
    providerType: provider.type,
  });
  const totalCount = customEntries.length + managedKeys.length;
  const adding = editing === true;
  const showList = expanded && totalCount > 0;

  const save = async (env: Record<string, string>) => {
    if (!canEdit || saving) return;
    setSaving(true);
    try {
      await onEnvChange(env);
      setEditing(undefined);
    } finally {
      setSaving(false);
    }
  };

  const saveEntry = async (key: string, value: string) => {
    const env = stripUndefinedEnv(currentEnv);
    if (typeof editing === 'string' && editing !== key) delete env[editing];
    env[key] = value;
    await save(env);
  };

  const deleteEntry = async (key: string) => {
    const env = stripUndefinedEnv(currentEnv);
    delete env[key];
    await save(env);
  };

  const formProps = {
    onCancel: () => setEditing(undefined),
    onSave: saveEntry,
    saving,
    validate: (key: string, value: string) =>
      validateCustomEnvEntry({ isCodingPlan, key, providerType: provider.type, value }),
  };

  return (
    <>
      <Form.Field
        divider={divider}
        label={t('settingAgent.envPage.envVars.title')}
        layout={'horizontal'}
        desc={t(
          isShared ? 'settingAgent.engine.envVars.descShared' : 'settingAgent.engine.envVars.desc',
          { name: HETEROGENEOUS_TYPE_LABELS[provider.type] },
        )}
      >
        <Flexbox horizontal align={'center'} gap={8}>
          <Text fontSize={13} type={'secondary'}>
            {totalCount === 0
              ? t('settingAgent.envPage.envVars.emptyCount')
              : managedKeys.length > 0
                ? t('settingAgent.envPage.envVars.countWithReadonly', {
                    count: totalCount,
                    readonlyCount: managedKeys.length,
                  })
                : t('settingAgent.envPage.envVars.count', { count: totalCount })}
          </Text>
          {totalCount > 0 && (
            <Button
              aria-expanded={expanded}
              size={'small'}
              variant={'text'}
              onClick={() => {
                setEditing(undefined);
                setExpanded(!expanded);
              }}
            >
              {t(
                expanded
                  ? 'settingAgent.envPage.envVars.collapse'
                  : 'settingAgent.envPage.envVars.expand',
              )}
            </Button>
          )}
          {canEdit && (
            <Button
              disabled={adding}
              icon={<Icon icon={PlusIcon} />}
              size={'small'}
              onClick={() => {
                setEditing(true);
                setExpanded(true);
              }}
            >
              {t('settingAgent.envPage.envVars.add')}
            </Button>
          )}
        </Flexbox>
      </Form.Field>
      {(showList || adding) && (
        <div {...stylex.props(styles.panel)}>
          <Flexbox gap={8}>
            {showList && (
              <div {...stylex.props(styles.list)}>
                {managedKeys.map((key) => (
                  <div key={key} {...stylex.props(styles.row)}>
                    <span title={key} {...stylex.props(styles.key)}>
                      {key}
                    </span>
                    <span {...stylex.props(styles.value)}>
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
                {customEntries.map(([key, value]) => {
                  if (editing === key)
                    return (
                      <div key={key} {...stylex.props(styles.row)}>
                        <Flexbox flex={1}>
                          <EnvEntryForm {...formProps} entry={{ key, value }} />
                        </Flexbox>
                      </div>
                    );

                  const secret = isSecretEnvKey(key);
                  const hidden = secret && !revealedKeys[key];
                  const revealLabel = t(
                    hidden
                      ? 'settingAgent.envPage.envVars.showValue'
                      : 'settingAgent.envPage.envVars.hideValue',
                  );
                  return (
                    <div key={key} {...stylex.props(styles.row)}>
                      <span title={key} {...stylex.props(styles.key)}>
                        {key}
                      </span>
                      <span title={hidden ? undefined : value} {...stylex.props(styles.value)}>
                        {hidden ? '••••••••' : value}
                      </span>
                      <Flexbox horizontal align={'center'} gap={4} style={{ flexShrink: 0 }}>
                        {secret && (
                          <>
                            <Tag size={'small'} style={{ marginInlineEnd: 0 }}>
                              {t('settingAgent.envPage.envVars.secretTag')}
                            </Tag>
                            <ActionIcon
                              aria-label={revealLabel}
                              icon={hidden ? EyeIcon : EyeOffIcon}
                              size={'small'}
                              title={revealLabel}
                              onClick={() =>
                                setRevealedKeys((prev) => ({ ...prev, [key]: !prev[key] }))
                              }
                            />
                          </>
                        )}
                        {canEdit && (
                          <>
                            <ActionIcon
                              aria-label={t('common:edit')}
                              disabled={saving}
                              icon={PencilIcon}
                              size={'small'}
                              title={t('common:edit')}
                              onClick={() => setEditing(key)}
                            />
                            <ActionIcon
                              aria-label={t('common:delete')}
                              disabled={saving}
                              icon={Trash2Icon}
                              size={'small'}
                              title={t('common:delete')}
                              onClick={() => void deleteEntry(key)}
                            />
                          </>
                        )}
                      </Flexbox>
                    </div>
                  );
                })}
              </div>
            )}
            {adding && <EnvEntryForm {...formProps} />}
            {canEdit && (
              <Text fontSize={12} type={'secondary'}>
                {t('settingAgent.envPage.envVars.effectOnNextRun')}
              </Text>
            )}
          </Flexbox>
        </div>
      )}
    </>
  );
};

export default EnvVarsRow;

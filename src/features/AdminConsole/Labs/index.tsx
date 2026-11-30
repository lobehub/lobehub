'use client';

import { ENABLE_BUSINESS_FEATURES } from '@lobechat/business-const';
import { isDesktop } from '@lobechat/const';
import type { AdminConsoleLabsMode } from '@lobechat/types';
import { ADMIN_CONSOLE_ERROR } from '@lobechat/types';
import {
  Alert,
  Button,
  Center,
  confirmModal,
  Empty,
  Flexbox,
  Segmented,
  Spin,
  Switch,
  Tag,
  Text,
  toast,
} from '@lobehub/ui';
import dayjs from 'dayjs';
import { FlaskConicalIcon } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import NavHeader from '@/features/NavHeader';
import SettingContainer from '@/features/Setting/SettingContainer';
import { adminConsoleService } from '@/services/adminConsole';
import { useDensityTokens } from '@/styles/density';
import { sx } from '@/styles/sx';

import { useAdminLabs } from '../hooks/useAdminLabs';
import { errorCodeOf } from '../ModelService/utils';
import { defaultFlagValue, flagsFingerprint, toSparseFlags } from './draft';
import {
  getLabExtraSwitches,
  getLabRowBadges,
  getVisibleLabRows,
  isLabRowReadOnly,
  isSelectorOnlyRow,
  LAB_EXTRA_COPY_STEM,
  LAB_FLAG_READ_ONLY,
  type LabMatrixRow,
  type LabRowSurface,
} from './matrix';
import { LAB_MATRIX_COLUMNS, styles } from './style';

interface LabRowProps {
  last: boolean;
  onToggle: (flag: string, value: boolean) => void;
  readOnly: boolean;
  row: LabMatrixRow;
  switchDisabled: boolean;
  value: boolean;
}

const LabRow = memo<LabRowProps>(({ last, onToggle, readOnly, row, switchDisabled, value }) => {
  const { flag } = row;
  const feature = row.kind === 'feature' ? row.feature : undefined;
  const { t } = useTranslation('adminConsole');
  const { t: tLabs } = useTranslation('labs');

  // Selector-only rows with upstream copy (`enableTaskVerify`); every other
  // one falls back to its raw flag.
  const copyStem = feature ? undefined : LAB_EXTRA_COPY_STEM[flag];
  const title = feature
    ? tLabs(`features.${feature.i18nKey}.title`)
    : copyStem
      ? tLabs(`features.${copyStem}.title`)
      : flag;
  const desc = feature
    ? tLabs(`features.${feature.i18nKey}.desc`)
    : copyStem
      ? tLabs(`features.${copyStem}.desc`)
      : '';

  return (
    <div {...sx(styles.row, { gridTemplateColumns: LAB_MATRIX_COLUMNS }, last && styles.rowLast)}>
      <div {...sx(styles.flagCell)}>
        <div {...sx(styles.flagTitle)}>
          <Text weight={500}>{title}</Text>
          {feature ? (
            <Tag color={feature.stage === 'alpha' ? 'warning' : 'info'} size={'small'}>
              {tLabs(`stage.${feature.stage}.label`)}
            </Tag>
          ) : null}
          {readOnly ? (
            <Tag color={'warning'} size={'small'}>
              {t('labs.badge.readOnly')}
            </Tag>
          ) : null}
        </div>
        {desc ? <span {...sx(styles.flagDesc)}>{desc}</span> : null}
        {isSelectorOnlyRow(row) ? (
          <span {...sx(styles.flagDesc)}>{t('labs.note.noSettingsEntry')}</span>
        ) : null}
        {feature?.noteI18nKey ? (
          <span {...sx(styles.flagDesc)}>{tLabs(`features.${feature.noteI18nKey}.note`)}</span>
        ) : null}
        {readOnly && LAB_FLAG_READ_ONLY[flag] === 'pageCollabDeployment' ? (
          <span {...sx(styles.flagDesc)}>{t('labs.note.pageCollabDeployment')}</span>
        ) : null}
        <span {...sx(styles.flagCode)}>{flag}</span>
      </div>

      <div {...sx(styles.badges)}>
        {getLabRowBadges(row).map((badge) => (
          <Tag key={badge} size={'small'}>
            {t(`labs.badge.${badge}`)}
          </Tag>
        ))}
      </div>

      <Switch
        checked={value}
        disabled={switchDisabled || readOnly}
        size={'small'}
        onChange={(next) => onToggle(flag, next)}
      />
    </div>
  );
});

LabRow.displayName = 'AdminLabRow';

const LAB_MODE_OPTION = [
  { labelKey: 'labs.mode.user', value: 'user' },
  { labelKey: 'labs.mode.admin', value: 'admin' },
] as const;

const Labs = memo(() => {
  const { t } = useTranslation('adminConsole');
  const tokens = useDensityTokens();
  const { data, error, isLoading, mutate } = useAdminLabs();
  // Experiments this surface cannot run are not listed at all (CUST-009):
  // `businessOnly` labs need the business feature service, `desktopOnly` labs
  // are Electron main-process features. The gate is a build-time constant, so
  // the matrix does not change while the page is open.
  const surface = useMemo<LabRowSurface>(
    () => ({ businessFeaturesEnabled: ENABLE_BUSINESS_FEATURES, isDesktop }),
    [],
  );
  const rows = useMemo(() => getVisibleLabRows(surface), [surface]);
  const extras = useMemo(() => getLabExtraSwitches(), []);

  const [mode, setMode] = useState<AdminConsoleLabsMode>('user');
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);

  /** Server row version the draft was built from; our own write must not reset it. */
  const draftVersion = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (!data) return;
    if (draftVersion.current === data.updatedAt) return;
    draftVersion.current = data.updatedAt;
    setMode(data.mode);
    setFlags({ ...data.flags });
  }, [data]);

  const dirty = data
    ? mode !== data.mode || flagsFingerprint(flags) !== flagsFingerprint(data.flags)
    : false;
  const switchDisabled = mode !== 'admin' || saving;

  const handleError = (cause: unknown) => {
    const code = errorCodeOf(cause);

    if (code === ADMIN_CONSOLE_ERROR.configConflict) {
      confirmModal({
        cancelText: t('labs.error.conflictDismiss'),
        content: t('labs.error.conflictContent'),
        okText: t('labs.error.conflictRefresh'),
        title: t('labs.error.conflictTitle'),
        onOk: async () => {
          draftVersion.current = null;
          await mutate();
        },
      });
      return;
    }

    if (code === ADMIN_CONSOLE_ERROR.invalidLabsConfig) {
      toast.error(t('labs.error.invalidLabsConfig'));
      return;
    }

    toast.error(code ?? t('labs.error.generic'));
  };

  const save = async () => {
    setSaving(true);
    try {
      const result = await adminConsoleService.updateLabsConfig({
        expectedUpdatedAt: data?.updatedAt ?? undefined,
        flags: toSparseFlags(flags),
        mode,
      });
      draftVersion.current = result.updatedAt;
      setMode(result.mode);
      setFlags({ ...result.flags });
      toast.success(t('labs.action.saved'));
      void mutate();
    } catch (cause) {
      handleError(cause);
    } finally {
      setSaving(false);
    }
  };

  /**
   * Mode is a deployment-wide decision, so it is confirmed before the draft
   * changes: the copy spells out who decides in each mode and that saving
   * `admin` immediately applies to every non-administrator.
   */
  const requestModeChange = (next: AdminConsoleLabsMode) => {
    if (next === mode) return;

    const toAdmin = next === 'admin';
    confirmModal({
      cancelText: t('labs.mode.confirmCancel'),
      content: toAdmin ? t('labs.mode.confirmToAdminContent') : t('labs.mode.confirmToUserContent'),
      okText: t('labs.mode.confirmOk'),
      title: toAdmin ? t('labs.mode.confirmToAdminTitle') : t('labs.mode.confirmToUserTitle'),
      onOk: () => setMode(next),
    });
  };

  const toggle = (flag: string, value: boolean) =>
    setFlags((previous) => ({ ...previous, [flag]: value }));

  return (
    <>
      <NavHeader>
        <Text weight={500}>{t('labs.title')}</Text>
      </NavHeader>
      <SettingContainer
        maxWidth={1024}
        paddingBlock={`${tokens.pagePaddingBlockStart}px 128px`}
        paddingInline={tokens.pagePaddingInline}
      >
        <Flexbox gap={16}>
          <Alert
            showIcon
            icon={FlaskConicalIcon}
            title={t('labs.desc')}
            type={'info'}
            variant={'filled'}
          />

          {isLoading && !data ? (
            <Center height={240}>
              <Spin />
            </Center>
          ) : error && !data ? (
            <Empty
              description={t('labs.error.loadFailed')}
              title={t('labs.title')}
              action={
                <Button onClick={() => void mutate()}>{t('labs.error.conflictRefresh')}</Button>
              }
            />
          ) : (
            <>
              <div {...sx(styles.card)}>
                <div {...sx(styles.cardHeader)}>
                  <div>
                    <div {...sx(styles.cardTitle)}>{t('labs.mode.title')}</div>
                    <div {...sx(styles.cardDesc)}>{t('labs.mode.desc')}</div>
                  </div>
                  <Flexbox horizontal align={'center'} gap={12} wrap={'wrap'}>
                    {data ? (
                      <Text fontSize={12} type={'secondary'}>
                        {t('labs.effectiveMode', {
                          mode: t(`labs.mode.${data.mode === 'admin' ? 'admin' : 'user'}`),
                        })}
                      </Text>
                    ) : null}
                    {data?.updatedAt ? (
                      <Text fontSize={12} type={'secondary'}>
                        {t('labs.updatedAt', {
                          time: dayjs(data.updatedAt).format('YYYY-MM-DD HH:mm'),
                        })}
                      </Text>
                    ) : null}
                    {data?.updatedBy ? (
                      <Text fontSize={12} type={'secondary'}>
                        {t('labs.updatedBy', { name: data.updatedBy })}
                      </Text>
                    ) : null}
                    <Button
                      disabled={!dirty}
                      loading={saving}
                      type={'primary'}
                      onClick={() => void save()}
                    >
                      {t('labs.action.save')}
                    </Button>
                  </Flexbox>
                </div>

                <Segmented
                  size={'small'}
                  value={mode}
                  options={LAB_MODE_OPTION.map(({ labelKey, value }) => ({
                    label: t(labelKey),
                    value,
                  }))}
                  onChange={(value) => requestModeChange(value as AdminConsoleLabsMode)}
                />
                <div {...sx(styles.cardDesc)}>
                  {mode === 'admin' ? t('labs.mode.adminDesc') : t('labs.mode.userDesc')}
                </div>
                {!dirty || mode === data?.mode ? null : (
                  <Text fontSize={12} type={'warning'}>
                    {t('labs.note.modePending')}
                  </Text>
                )}
              </div>

              <div {...sx(styles.card)}>
                <div>
                  <div {...sx(styles.cardTitle)}>{t('labs.flags.title')}</div>
                  <div {...sx(styles.cardDesc)}>{t('labs.flags.desc')}</div>
                  <div {...sx(styles.cardDesc)}>{t('labs.note.unsetOff')}</div>
                </div>
                {!switchDisabled ? null : (
                  <Text fontSize={12} type={'secondary'}>
                    {t('labs.note.userMode')}
                  </Text>
                )}

                <div {...sx(styles.headerRow, { gridTemplateColumns: LAB_MATRIX_COLUMNS })}>
                  <span>{t('labs.column.flag')}</span>
                  <span>{t('labs.column.availability')}</span>
                  <span>{t('labs.column.switch')}</span>
                </div>

                {rows.map((row: LabMatrixRow, index) => (
                  <LabRow
                    key={row.flag}
                    last={index === rows.length - 1}
                    readOnly={isLabRowReadOnly(row)}
                    row={row}
                    switchDisabled={switchDisabled}
                    value={flags[row.flag] ?? defaultFlagValue(row.flag)}
                    onToggle={toggle}
                  />
                ))}
              </div>

              {extras.length > 0 ? (
                <div {...sx(styles.card)}>
                  <div>
                    <div {...sx(styles.cardTitle)}>{t('labs.extra.title')}</div>
                    <div {...sx(styles.cardDesc)}>{t('labs.extra.desc')}</div>
                  </div>

                  <div {...sx(styles.headerRow, { gridTemplateColumns: LAB_MATRIX_COLUMNS })}>
                    <span>{t('labs.column.flag')}</span>
                    <span>{t('labs.column.availability')}</span>
                    <span>{t('labs.column.switch')}</span>
                  </div>

                  {extras.map((row: LabMatrixRow, index) => (
                    <LabRow
                      key={row.flag}
                      last={index === extras.length - 1}
                      readOnly={isLabRowReadOnly(row)}
                      row={row}
                      switchDisabled={switchDisabled}
                      value={flags[row.flag] ?? defaultFlagValue(row.flag)}
                      onToggle={toggle}
                    />
                  ))}
                </div>
              ) : null}
            </>
          )}
        </Flexbox>
      </SettingContainer>
    </>
  );
});

Labs.displayName = 'AdminLabs';

export default Labs;

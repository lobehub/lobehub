'use client';

import { ClaudeCode, Codex, HermesAgent } from '@lobehub/icons';
import { Button, Divider, Flexbox, Icon, Text, useModalContext } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronRightIcon, CloudIcon, ServerIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { createAgentCharacterTab } from '@/components/AgentAvatar/pickerTab';
import EmojiPicker from '@/components/EmojiPicker';
import { ICON_SIZE } from '@/const/iconSize';
import { createAgentPersonaTab } from '@/features/ChiefAgent/PersonaTab';
import { ConnectAgentContent } from '@/features/ConnectAgent';
import CreateVisibilityField, { useCreateVisibility } from '@/features/CreateVisibilityField';
import { useGlobalStore } from '@/store/global';
import { globalGeneralSelectors } from '@/store/global/selectors';
import { useDensity } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';

import DeviceField from './DeviceField';
import IdentityFields from './IdentityFields';
import {
  useCreateAgentIdentityForm,
  type UseCreateAgentIdentityFormOptions,
  useCreateRuntimeMode,
} from './useCreateAgentIdentityForm';

const styles = stylex.create({
  boundDeviceCard: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillQuaternary,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    columnGap: densityTokens['--lobe-density-space-base'],
    display: 'flex',
    paddingBlock: densityTokens['--lobe-density-space-md'],
    paddingInline: densityTokens['--lobe-density-space-base'],
  },
  boundDeviceIcon: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillSecondary,
    borderRadius: cssVar.borderRadius,
    color: cssVar.colorText,
    display: 'flex',
    flexShrink: 0,
    height: 32,
    justifyContent: 'center',
    width: 32,
  },
  boundDeviceIconCloud: {
    backgroundColor: cssVar.colorInfoBg,
    color: cssVar.colorInfoText,
  },
  draftBar: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillQuaternary,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: 1,
    columnGap: 8,
    display: 'flex',
    paddingBlock: 6,
    paddingInline: 10,
  },
  orDivider: {
    color: cssVar.colorTextDescription,
    fontSize: 12,
    marginBlock: 0,
  },
  // Filled and borderless with a trailing chevron: a way into another path,
  // not one more row of the bordered device radio group above it.
  runtimeEntry: {
    alignItems: 'center',
    backgroundColor: {
      ':hover': cssVar.colorFillTertiary,
      'default': cssVar.colorFillQuaternary,
    },
    borderColor: 'currentcolor',
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'none',
    borderWidth: 0,
    color: cssVar.colorText,
    columnGap: densityTokens['--lobe-density-space-base'],
    cursor: 'pointer',
    display: 'flex',
    paddingBlock: densityTokens['--lobe-density-space-md'],
    paddingInline: densityTokens['--lobe-density-space-base'],
    textAlign: 'start',
    width: '100%',
  },
  runtimeEntryChevron: {
    color: cssVar.colorTextTertiary,
    flexShrink: 0,
  },
  runtimeEntryDisabled: {
    backgroundColor: {
      ':hover': cssVar.colorFillQuaternary,
      'default': cssVar.colorFillQuaternary,
    },
    cursor: 'not-allowed',
    opacity: 0.5,
  },
});

export interface CreateAgentIdentityContentProps extends UseCreateAgentIdentityFormOptions {
  /** Notifies the host modal when switching between native creation and the third-party runtime picker. */
  onModeChange?: (mode: 'create' | 'runtime') => void;
}

/** Shown side by side, large enough that each brand is recognizable. */
const runtimeBrands = [ClaudeCode, Codex, HermesAgent];

/** Create directly, or choose an installed runtime on the user's own machine. */
const CreateAgentIdentityContent = memo<CreateAgentIdentityContentProps>(
  ({ boundDevice, groupId, onCreated, onModeChange, visibility }) => {
    const { t } = useTranslation(['setting', 'common']);
    const { close } = useModalContext();
    const locale = useGlobalStore(globalGeneralSelectors.currentLanguage);
    const { compact, tokens } = useDensity();
    const avatarSize = compact ? 52 : 60;
    // `visibility` is only the starting point; in a workspace the user sees and
    // can change who the agent is for before it exists. A private workspace
    // device cannot be set as the shared default of a public workspace agent, so
    // block switching to `public` unless a folder already locked the choice.
    const rawVisibilityState = useCreateVisibility({
      groupId,
      visibility: visibility ?? (boundDevice?.visibility === 'private' ? 'private' : undefined),
    });
    const privateDeviceLocksVisibility =
      boundDevice?.visibility === 'private' && !rawVisibilityState.locked;
    const visibilityState = privateDeviceLocksVisibility
      ? {
          ...rawVisibilityState,
          canPublish: false,
          publishBlockedReason: t('settingAgent.devicePolicy.privateDevicePublicAgent'),
          value: 'private' as const,
        }
      : rawVisibilityState;
    /** Shown under the identity row: the modal stays open, so the refusal belongs next to the control. */
    const [avatarError, setAvatarError] = useState('');
    const { pickingRuntime, runtimeCreating, setRuntimeCreating, setRuntimeMode } =
      useCreateRuntimeMode(onModeChange);
    const form = useCreateAgentIdentityForm({
      boundDevice,
      groupId,
      onCreated: (agentId, created) => {
        close();
        onCreated(agentId, created);
      },
      visibility: visibilityState.value,
    });

    const runtimeEntryDisabled = form.saving || form.uploading || form.alreadyCreated;

    if (pickingRuntime) {
      const customAvatar = form.runtimeIdentity.avatar;
      const customName = form.runtimeIdentity.name?.trim();
      const hasCustomIdentity = Boolean(customAvatar || customName);

      return (
        <Flexbox
          gap={8}
          paddingBlock={`4px ${tokens.spaceXl}px`}
          paddingInline={tokens.modalPadding}
        >
          {hasCustomIdentity && (
            <div {...stylex.props(styles.draftBar)}>
              {customAvatar && (
                <AgentAvatar avatar={customAvatar} name={customName || form.name} size={24} />
              )}
              <Text
                ellipsis
                fontSize={13}
                style={{ flex: 1, minWidth: 0 }}
                type={customName ? undefined : 'secondary'}
                weight={customName ? 500 : undefined}
              >
                {customName || t('settingAgent.avatar.title', { ns: 'setting' })}
              </Text>
              <Button
                disabled={runtimeCreating}
                size={'small'}
                variant={'text'}
                onClick={() => setRuntimeMode(false)}
              >
                {t('edit', { ns: 'common' })}
              </Button>
            </div>
          )}
          <ConnectAgentContent
            groupId={groupId}
            visibility={visibilityState.value}
            draft={{
              ...form.runtimeIdentity,
              onBack: () => setRuntimeMode(false),
              onCreated: (id, device) => {
                close();
                onCreated(id, { device });
              },
              onCreatingChange: setRuntimeCreating,
            }}
          />
        </Flexbox>
      );
    }

    return (
      <Flexbox gap={tokens.spaceXl} padding={tokens.modalPadding}>
        <Flexbox gap={tokens.spaceXs}>
          <Flexbox horizontal align={'flex-end'} gap={tokens.spaceLg}>
            <EmojiPicker
              allowUpload
              allowDelete={form.avatar !== form.initialAvatar}
              loading={form.uploading}
              locale={locale}
              popupProps={{ placement: 'bottom' }}
              shape={'square'}
              size={avatarSize}
              customRender={() => (
                <AgentAvatar
                  avatar={form.avatar}
                  className={'lobe-emoji-picker-avatar'}
                  name={form.name}
                  size={avatarSize}
                />
              )}
              value={form.avatar}
              // Same avatar the agent will keep after creation: drawn once when
              // the form opens and submitted directly unless the user picks another.
              customTabs={[
                createAgentCharacterTab(),
                createAgentPersonaTab(t('settingAgent.avatar.persona', { ns: 'setting' })),
              ]}
              onDelete={() => form.setAvatar(undefined)}
              onChange={(avatar) => {
                setAvatarError('');
                form.setAvatar(avatar);
              }}
              onUpload={async (file) => {
                setAvatarError('');
                const outcome = await form.uploadAvatar(file);
                if (outcome === 'tooLarge')
                  setAvatarError(t('settingAgent.avatar.sizeExceeded', { ns: 'setting' }));
                if (outcome === 'failed')
                  setAvatarError(t('settingAgent.avatar.uploadFailed', { ns: 'setting' }));
              }}
            />
            <Flexbox flex={1} style={{ minWidth: 0 }}>
              <IdentityFields nameOnly form={form} />
            </Flexbox>
          </Flexbox>
          {avatarError && (
            <Text fontSize={12} role={'alert'} type={'danger'}>
              {avatarError}
            </Text>
          )}
        </Flexbox>
        {boundDevice ? (
          <Flexbox gap={tokens.spaceXs}>
            <Text
              fontSize={tokens.fontSize}
              lineHeight={`${tokens.lineHeight}px`}
              type={'secondary'}
            >
              {t('settingAgent.device.label')}
            </Text>
            <div {...stylex.props(styles.boundDeviceCard)}>
              <span
                {...stylex.props(
                  styles.boundDeviceIcon,
                  boundDevice.isCloud && styles.boundDeviceIconCloud,
                )}
              >
                <Icon icon={boundDevice.isCloud ? CloudIcon : ServerIcon} size={ICON_SIZE.md} />
              </span>
              <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
                <Text
                  ellipsis
                  fontSize={tokens.fontSize}
                  lineHeight={`${tokens.lineHeight}px`}
                  weight={500}
                >
                  {boundDevice.displayName || boundDevice.deviceId}
                </Text>
                <Text fontSize={12} type={'secondary'}>
                  {t('settingAgent.device.preboundDesc')}
                </Text>
              </Flexbox>
            </div>
          </Flexbox>
        ) : (
          <DeviceField cloudHost={form.cloudHost} value={form.device} onChange={form.setDevice} />
        )}
        <CreateVisibilityField state={visibilityState} />
        {!boundDevice && (
          <>
            <Divider {...stylex.props(styles.orDivider)}>{t('or', { ns: 'common' })}</Divider>
            <button
              disabled={runtimeEntryDisabled}
              type={'button'}
              {...stylex.props(
                styles.runtimeEntry,
                runtimeEntryDisabled && styles.runtimeEntryDisabled,
              )}
              onClick={() => setRuntimeMode(true)}
            >
              <Flexbox aria-hidden horizontal align={'center'} gap={4} style={{ flex: 'none' }}>
                {runtimeBrands.map((brand) => (
                  <brand.Avatar key={brand.title} size={tokens.largeIconSize} />
                ))}
              </Flexbox>
              <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
                <Text fontSize={tokens.fontSize} lineHeight={`${tokens.lineHeight}px`} weight={500}>
                  {t('settingAgent.identity.externalRuntimeEntry')}
                </Text>
                <Text fontSize={12} type={'secondary'}>
                  {t('settingAgent.identity.externalRuntimeDesc')}
                </Text>
              </Flexbox>
              <Icon
                icon={ChevronRightIcon}
                size={ICON_SIZE.md}
                {...stylex.props(styles.runtimeEntryChevron)}
              />
            </button>
          </>
        )}
        {form.error && (
          <Text fontSize={12} role={'alert'} type={'danger'}>
            {form.error}
          </Text>
        )}
        <Flexbox horizontal align={'center'} gap={8} justify={'flex-end'}>
          <Button disabled={form.saving} onClick={() => close()}>
            {t('cancel', { ns: 'common' })}
          </Button>
          <Button
            disabled={form.saving || form.uploading}
            loading={form.saving}
            variant={'primary'}
            onClick={() => {
              void form.submit();
            }}
          >
            {t('settingAgent.identity.create', { ns: 'setting' })}
          </Button>
        </Flexbox>
      </Flexbox>
    );
  },
);

export default CreateAgentIdentityContent;

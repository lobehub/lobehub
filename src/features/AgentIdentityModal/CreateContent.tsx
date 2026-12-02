'use client';

import { ClaudeCode, Codex, HermesAgent } from '@lobehub/icons';
import { Avatar, Button, Flexbox, Icon, Text, Tooltip, useModalContext } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronRightIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { createAgentCharacterTab } from '@/components/AgentAvatar/pickerTab';
import EmojiPicker from '@/components/EmojiPicker';
import { ConnectAgentContent } from '@/features/ConnectAgent';
import CreateVisibilityField, { useCreateVisibility } from '@/features/CreateVisibilityField';
import { useGlobalStore } from '@/store/global';
import { globalGeneralSelectors } from '@/store/global/selectors';

import DeviceField from './DeviceField';
import IdentityFields from './IdentityFields';
import {
  useCreateAgentIdentityForm,
  type UseCreateAgentIdentityFormOptions,
  useCreateRuntimeMode,
} from './useCreateAgentIdentityForm';

const styles = stylex.create({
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
  runtimeEntry: {
    flexShrink: 1,
    minWidth: 0,
    paddingInline: 6,
  },
  runtimeEntryChevron: {
    color: cssVar.colorTextTertiary,
    flexShrink: 0,
  },
});

export interface CreateAgentIdentityContentProps extends UseCreateAgentIdentityFormOptions {
  /** Notifies the host modal when switching between native creation and the third-party runtime picker. */
  onModeChange?: (mode: 'create' | 'runtime') => void;
}

const runtimeMarks = [ClaudeCode, Codex, HermesAgent].map((brand) => ({
  avatar: <brand.Avatar size={16} />,
  key: brand.title,
}));

/** Create directly, or choose an installed runtime on the user's own machine. */
const CreateAgentIdentityContent = memo<CreateAgentIdentityContentProps>(
  ({ groupId, onCreated, onModeChange, visibility }) => {
    const { t } = useTranslation(['setting', 'common']);
    const { close } = useModalContext();
    const locale = useGlobalStore(globalGeneralSelectors.currentLanguage);
    // `visibility` is only the starting point; in a workspace the user sees and
    // can change who the agent is for before it exists.
    const visibilityState = useCreateVisibility({ groupId, visibility });
    /** Shown under the identity row: the modal stays open, so the refusal belongs next to the control. */
    const [avatarError, setAvatarError] = useState('');
    const { pickingRuntime, runtimeCreating, setRuntimeCreating, setRuntimeMode } =
      useCreateRuntimeMode(onModeChange);
    const form = useCreateAgentIdentityForm({
      groupId,
      onCreated: (agentId, created) => {
        close();
        onCreated(agentId, created);
      },
      visibility: visibilityState.value,
    });

    if (pickingRuntime) {
      const customAvatar = form.runtimeIdentity.avatar;
      const customName = form.runtimeIdentity.name?.trim();
      const hasCustomIdentity = Boolean(customAvatar || customName);

      return (
        <Flexbox gap={8} paddingBlock={'4px 16px'} paddingInline={20}>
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
      <Flexbox gap={16} padding={20}>
        <Flexbox gap={6}>
          <Flexbox horizontal align={'flex-end'} gap={14}>
            <EmojiPicker
              allowUpload
              allowDelete={form.avatar !== form.initialAvatar}
              customTabs={[createAgentCharacterTab()]}
              loading={form.uploading}
              locale={locale}
              popupProps={{ placement: 'bottom' }}
              shape={'square'}
              size={60}
              value={form.avatar}
              // Same avatar the agent will keep after creation: drawn once when
              // the form opens and submitted directly unless the user picks another.
              customRender={() => (
                <AgentAvatar
                  avatar={form.avatar}
                  className={'lobe-emoji-picker-avatar'}
                  name={form.name}
                  size={60}
                />
              )}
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
        <DeviceField cloudHost={form.cloudHost} value={form.device} onChange={form.setDevice} />
        <CreateVisibilityField state={visibilityState} />
        {form.error && (
          <Text fontSize={12} role={'alert'} type={'danger'}>
            {form.error}
          </Text>
        )}
        <Flexbox
          horizontal
          align={'center'}
          gap={12}
          justify={'space-between'}
          style={{ paddingBlockStart: 4 }}
        >
          <Tooltip title={t('settingAgent.identity.externalRuntimeDesc')}>
            <Button
              disabled={form.saving || form.uploading || form.alreadyCreated}
              size={'small'}
              variant={'text'}
              {...stylex.props(styles.runtimeEntry)}
              onClick={() => setRuntimeMode(true)}
            >
              <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
                <Avatar.Group aria-hidden items={runtimeMarks} shape={'circle'} size={16} />
                <Text ellipsis fontSize={13} type={'secondary'}>
                  {t('settingAgent.identity.externalRuntime')}
                </Text>
                <Icon
                  icon={ChevronRightIcon}
                  size={14}
                  {...stylex.props(styles.runtimeEntryChevron)}
                />
              </Flexbox>
            </Button>
          </Tooltip>
          <Flexbox horizontal align={'center'} gap={8} style={{ flex: 'none' }}>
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
      </Flexbox>
    );
  },
);

export default CreateAgentIdentityContent;

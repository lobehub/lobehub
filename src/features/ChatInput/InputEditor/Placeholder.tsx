import { KeyEnum } from '@lobechat/const/hotkeys';
import { oppositeFollowUpBehavior } from '@lobechat/types';
import { combineKeys, Flexbox, Hotkey } from '@lobehub/ui';
import { memo } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { useAgentId } from '@/features/ChatInput/hooks/useAgentId';
import { useUserStore } from '@/store/user';
import { preferenceSelectors, userGeneralSettingsSelectors } from '@/store/user/selectors';

import { useEffectiveAgentMode } from '../hooks/useEffectiveAgentMode';
import { useChatInputStore } from '../store';

export type PlaceholderVariant = 'default' | 'followUp';

interface PlaceholderProps {
  heterogeneousName?: string;
  showAgentAssignmentHint?: boolean;
  variant?: PlaceholderVariant;
}

const Placeholder = memo<PlaceholderProps>(
  ({ heterogeneousName, showAgentAssignmentHint = false, variant = 'default' }) => {
    const useCmdEnterToSend = useUserStore(preferenceSelectors.useCmdEnterToSend);
    const followUpBehavior = useUserStore(userGeneralSettingsSelectors.followUpBehavior);
    // Expanded, Cmd/Ctrl+Enter is the plain send key: nothing to send the other way.
    const offersAlternateSend = useChatInputStore((s) => !!s.resolveAlternateSend && !s.expand);
    const wrapperShortcut = useCmdEnterToSend
      ? KeyEnum.Enter
      : combineKeys([KeyEnum.Mod, KeyEnum.Enter]);
    const { t } = useTranslation('chat');

    const agentId = useAgentId();
    const { isAgentRuntimeMode } = useEffectiveAgentMode(agentId);

    const isHeterogeneous = !!heterogeneousName;

    if (variant === 'followUp') {
      // Where Enter sends, Cmd/Ctrl+Enter sends this one with the opposite
      // Follow-up behavior; say which.
      if (!useCmdEnterToSend && offersAlternateSend) {
        const alternate = oppositeFollowUpBehavior(followUpBehavior);
        return (
          <Flexbox horizontal align={'center'} as={'span'} gap={4} wrap={'wrap'}>
            <Trans
              i18nKey={`followUpPlaceholderAlternate.${alternate}`}
              ns={'chat'}
              components={{
                key: (
                  <Hotkey
                    as={'span'}
                    keys={combineKeys([KeyEnum.Mod, KeyEnum.Enter])}
                    style={{ color: 'inherit' }}
                    styles={{ kbdStyle: { color: 'inhert' } }}
                    variant={'borderless'}
                  />
                ),
              }}
            />
          </Flexbox>
        );
      }
      return (
        <span>
          {t(isHeterogeneous ? 'followUpPlaceholderHeterogeneous' : 'followUpPlaceholder')}
        </span>
      );
    }

    const i18nKey = isHeterogeneous
      ? 'sendPlaceholderHeterogeneous'
      : isAgentRuntimeMode
        ? showAgentAssignmentHint
          ? 'sendPlaceholderWithAgentAssignment'
          : 'sendPlaceholder'
        : showAgentAssignmentHint
          ? 'sendPlaceholderChatWithAgentAssignment'
          : 'sendPlaceholderChat';

    return (
      <Flexbox horizontal align={'center'} as={'span'} gap={4} wrap={'wrap'}>
        <Trans
          i18nKey={i18nKey}
          ns={'chat'}
          values={isHeterogeneous ? { name: heterogeneousName } : undefined}
          components={{
            hotkey: (
              <Trans
                i18nKey={'input.warpWithKey'}
                ns={'chat'}
                components={{
                  key: (
                    <Hotkey
                      as={'span'}
                      keys={wrapperShortcut}
                      style={{ color: 'inherit' }}
                      styles={{ kbdStyle: { color: 'inhert' } }}
                      variant={'borderless'}
                    />
                  ),
                }}
              />
            ),
          }}
        />
        {!showAgentAssignmentHint && !isHeterogeneous && '...'}
      </Flexbox>
    );
  },
);

export default Placeholder;

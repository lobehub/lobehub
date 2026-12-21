import { Flexbox, Switch } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { KeyboardEvent } from 'react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import InfoTooltip from '@/components/InfoTooltip';
import { useAgentStore } from '@/store/agent';
import { chatConfigByIdSelectors } from '@/store/agent/selectors';
import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

const styles = stylex.create({
  label: { fontSize: '12px', color: cssVar.colorTextTertiary },
  note: { fontSize: '12px', color: cssVar.colorTextSecondary },
  root: {
    flexShrink: 0,
    minHeight: '40px',
    paddingBlock: '8px',
    paddingInline: '12px',
    backgroundColor: cssVar.colorFillQuaternary,
  },
});

/** The host menu would otherwise take these for item activation. */
const keepToggleKeys = (event: KeyboardEvent) => {
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
};

interface PreserveThinkingBarProps {
  agentId: string;
  model: string;
  provider: string;
}

/**
 * The user's setting for replaying historical reasoning on this model.
 *
 * Unlike the effort beside it, a topic never pins it: it is saved per user +
 * provider + model and applies to every topic. An agent that made its own choice
 * overrides it, which the row says outright — the switch would otherwise look
 * broken in that agent's conversations.
 */
const PreserveThinkingBar = memo<PreserveThinkingBarProps>(({ agentId, model, provider }) => {
  const { t } = useTranslation('chat');
  const enabled = useAiInfraStore(aiModelSelectors.isModelPreserveThinkingEnabled(model, provider));
  const updating = useAiInfraStore(
    aiModelSelectors.isModelReasoningConfigUpdating(model, provider),
  );
  const updateModelReasoningConfig = useAiInfraStore((s) => s.updateModelReasoningConfig);
  const agentChoice = useAgentStore(
    (s) => chatConfigByIdSelectors.getChatConfigById(agentId)(s).preserveThinking,
  );
  const title = t('extendParams.preserveThinking.title');

  return (
    <Flexbox className={stylex.props(styles.root).className} gap={4} onKeyDown={keepToggleKeys}>
      <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
        <Flexbox horizontal align={'center'} gap={4}>
          <span {...stylex.props(styles.label)}>{title}</span>
          <InfoTooltip title={t('extendParams.preserveThinking.modelDesc')} />
        </Flexbox>
        <Switch
          aria-label={title}
          checked={enabled}
          disabled={updating}
          size={'small'}
          onChange={(preserveThinking) => {
            // The store action already rolls back and toasts on failure.
            void updateModelReasoningConfig(model, provider, { preserveThinking }).catch(() => {});
          }}
        />
      </Flexbox>
      {typeof agentChoice === 'boolean' && (
        <span {...stylex.props(styles.note)}>
          {t('extendParams.preserveThinking.agentOverride', {
            value: agentChoice
              ? t('extendParams.preserveThinking.on')
              : t('extendParams.preserveThinking.off'),
          })}
        </span>
      )}
    </Flexbox>
  );
});

PreserveThinkingBar.displayName = 'PreserveThinkingBar';

export default PreserveThinkingBar;

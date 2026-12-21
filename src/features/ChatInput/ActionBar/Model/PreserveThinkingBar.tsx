import { Flexbox, Switch } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { KeyboardEvent } from 'react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import InfoTooltip from '@/components/InfoTooltip';
import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

const styles = stylex.create({
  label: { fontSize: '12px', color: cssVar.colorTextTertiary },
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
  model: string;
  provider: string;
}

/**
 * The user's setting for replaying historical reasoning on this model.
 *
 * Saved per user + provider + model. Unlike the effort beside it, a topic never
 * pins it, so a change applies to every agent and topic using the model.
 */
const PreserveThinkingBar = memo<PreserveThinkingBarProps>(({ model, provider }) => {
  const { t } = useTranslation('chat');
  const enabled = useAiInfraStore(aiModelSelectors.isModelPreserveThinkingEnabled(model, provider));
  const updating = useAiInfraStore(
    aiModelSelectors.isModelReasoningConfigUpdating(model, provider),
  );
  const updateModelReasoningConfig = useAiInfraStore((s) => s.updateModelReasoningConfig);
  const title = t('extendParams.preserveThinking.title');

  return (
    <Flexbox
      horizontal
      align={'center'}
      className={stylex.props(styles.root).className}
      gap={12}
      justify={'space-between'}
      onKeyDown={keepToggleKeys}
    >
      <Flexbox horizontal align={'center'} gap={4}>
        <span {...stylex.props(styles.label)}>{title}</span>
        <InfoTooltip title={t('extendParams.preserveThinking.desc')} />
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
  );
});

PreserveThinkingBar.displayName = 'PreserveThinkingBar';

export default PreserveThinkingBar;

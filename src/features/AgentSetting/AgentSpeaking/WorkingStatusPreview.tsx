import { agentDisplayName } from '@lobechat/types';
import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';

const blink = stylex.keyframes({
  '0%, 80%, 100%': { opacity: 0.25 },
  '40%': { opacity: 1 },
});

const styles = stylex.create({
  caption: { color: cssVar.colorTextTertiary, fontSize: cssVar.fontSizeSM },
  composer: {
    height: '40px',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: '1px',
    backgroundColor: cssVar.colorBgContainer,
  },
  delay: (index: number) => ({ animationDelay: `${index * 160}ms` }),
  dot: {
    width: '4px',
    height: '4px',
    borderRadius: '50%',
    animationDuration: '1.2s',
    animationIterationCount: 'infinite',
    animationName: { 'default': blink, '@media (prefers-reduced-motion: reduce)': 'none' },
    backgroundColor: 'currentcolor',
  },
  frame: {
    maxWidth: '400px',
    padding: '12px',
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorFillQuaternary,
  },
  label: { overflow: 'hidden', minWidth: 0, textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  line: { minWidth: 0, color: cssVar.colorTextSecondary, fontSize: cssVar.fontSizeSM },
});

/** The dots beside the text already say that work goes on, so the chat drops the ones in it. */
const withoutDots = (text: string) => text.replace(/(?:…|\.{3})+\s*$/u, '');

/**
 * The line above a group chat's input while the agent replies, as the chat itself shows it: one
 * line per text, of which each reply takes one.
 */
const WorkingStatusPreview = memo<{ agentId: string; texts: string[] }>(({ agentId, texts }) => {
  const { t } = useTranslation('setting');
  const meta = useAgentStore(agentSelectors.getAgentMetaById(agentId));
  const name = agentDisplayName(meta);
  const statuses = [...new Set(texts.map(withoutDots).filter(Boolean))];
  const lines = statuses.length ? statuses : [t('settingOpening.workingStatusText.placeholder')];

  return (
    <Flexbox gap={8} {...stylex.props(styles.frame)}>
      <div {...stylex.props(styles.caption)}>
        {t(
          lines.length > 1
            ? 'settingOpening.workingStatusText.previewRandom'
            : 'settingOpening.workingStatusText.preview',
        )}
      </div>
      {lines.map((status) => (
        <Flexbox horizontal align={'center'} gap={6} key={status} {...stylex.props(styles.line)}>
          <AgentAvatar
            agentId={agentId}
            avatar={meta.avatar}
            background={meta.backgroundColor}
            name={name}
            shape={'circle'}
            size={16}
          />
          <span {...stylex.props(styles.label)}>{[name, status].filter(Boolean).join(' · ')}</span>
          <Flexbox aria-hidden horizontal align={'center'} flex={'none'} gap={3}>
            {[0, 1, 2].map((index) => (
              <span key={index} {...stylex.props(styles.dot, styles.delay(index))} />
            ))}
          </Flexbox>
        </Flexbox>
      ))}
      <div aria-hidden {...stylex.props(styles.composer)} />
    </Flexbox>
  );
});

WorkingStatusPreview.displayName = 'WorkingStatusPreview';

export default WorkingStatusPreview;

'use client';

import { Button, Flexbox, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CopyIcon } from 'lucide-react';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';

import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  prompt: {
    overflow: 'auto',
    maxHeight: '180px',
    paddingBlock: '10px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderRadius: cssVar.borderRadius,
    fontSize: '13px',
    lineHeight: 1.6,
    color: cssVar.colorTextSecondary,
    whiteSpace: 'pre-wrap',
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  title: { fontSize: '13px', fontWeight: 500 },
});

interface PromptBlockProps {
  description: string;
  prompt: string;
  title: string;
}

/** A prompt that the developer copies into a coding agent, and what it is for. */
const PromptBlock: FC<PromptBlockProps> = ({ description, prompt, title }) => {
  const { t } = useTranslation('auth');

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      toast.success(t('oauthApp.integration.promptCopied'));
    } catch {
      toast.error(t('oauthApp.copy.error'));
    }
  };

  return (
    <Flexbox gap={12}>
      <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
        <Flexbox gap={2}>
          <span {...stylex.props(styles.title)}>{title}</span>
          <Text style={{ fontSize: 12 }} type={'secondary'}>
            {description}
          </Text>
        </Flexbox>
        <Button
          icon={<CopyIcon size="1em" />}
          style={{ flex: 'none' }}
          variant={'primary'}
          onClick={copyPrompt}
        >
          {t('oauthApp.integration.copyPrompt')}
        </Button>
      </Flexbox>
      <div {...stylex.props(styles.prompt)}>{prompt}</div>
    </Flexbox>
  );
};

export default PromptBlock;

'use client';

import { Flexbox } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import GenerationMediaModeSegment from '@/routes/(main)/(create)/features/GenerationInput/GenerationMediaModeSegment';
import { useDensityTokens } from '@/styles/density';

interface PromptTitleProps {
  mode: 'image' | 'music' | 'video';
}

const PromptTitle = memo<PromptTitleProps>(({ mode }) => {
  const { t } = useTranslation('common');
  const { displayFontSize, space3xl } = useDensityTokens();

  return (
    <Flexbox
      horizontal
      align={'center'}
      justify={'center'}
      style={{ fontSize: displayFontSize, fontWeight: 'bold', marginBottom: space3xl }}
      width={'100%'}
    >
      {t('generation.hero.taglinePrefix')}
      <GenerationMediaModeSegment layout={'hero'} mode={mode} />
    </Flexbox>
  );
});

PromptTitle.displayName = 'PromptTitle';

export default PromptTitle;

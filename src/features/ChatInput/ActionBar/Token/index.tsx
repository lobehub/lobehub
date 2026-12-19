import { ActionIcon } from '@lobehub/ui';
import { ChartPie } from 'lucide-react';
import { memo, type PropsWithChildren, use } from 'react';
import { useTranslation } from 'react-i18next';

import dynamic from '@/libs/next/dynamic';

import { LoopContextTrigger } from './loopContextTrigger';
import { useShowContextWindow } from './useShowContextWindow';

const LargeTokenContent = dynamic(() => import('./TokenTag'), { ssr: false });

const Token = memo<PropsWithChildren>(({ children }) => {
  const showTag = useShowContextWindow();

  return showTag && children;
});

const ContextWindow = () => {
  const open = use(LoopContextTrigger);
  const { t } = useTranslation('chat');
  if (open)
    return (
      <ActionIcon
        aria-label={t('loop.context.title')}
        icon={ChartPie}
        size={'small'}
        title={t('loop.context.title')}
        onClick={open}
      />
    );
  return (
    <Token>
      <LargeTokenContent />
    </Token>
  );
};

export default ContextWindow;

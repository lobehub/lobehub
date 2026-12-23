import { isDesktop } from '@lobechat/const';
import { memo } from 'react';

import OllamaSetupGuide from '@/components/OllamaSetupGuide';
import { ErrorActionContainer } from '@/features/Conversation/Error/style';

import OllamaDesktopSetupGuide from './Desktop';

const SetupGuide = memo<{ container?: boolean; corsOnly?: boolean }>(
  ({ container = true, corsOnly = false }) => {
    const content =
      isDesktop && !corsOnly ? (
        <OllamaDesktopSetupGuide />
      ) : (
        <OllamaSetupGuide corsOnly={corsOnly} />
      );

    if (!container) return content;

    return <ErrorActionContainer style={{ paddingBlock: 0 }}>{content}</ErrorActionContainer>;
  },
);

export default SetupGuide;

import { Markdown } from '@lobehub/ui';
import { memo } from 'react';

import { sx } from '@/styles/sx';

import { containerFallback, containerStyles } from '../style';

const Preview = memo<{ content: string }>(({ content }) => {
  return (
    <div
      {...sx(containerStyles.preview, containerStyles.previewText, containerFallback.preview, {
        padding: '24px 28px',
      })}
    >
      <Markdown variant={'chat'}>{content}</Markdown>
    </div>
  );
});

export default Preview;

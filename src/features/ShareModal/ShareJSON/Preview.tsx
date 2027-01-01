import { Highlighter } from '@lobehub/ui';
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
      <Highlighter
        wrap
        language={'json'}
        variant={'borderless'}
        style={{
          fontSize: 12,
        }}
      >
        {content}
      </Highlighter>
    </div>
  );
});

export default Preview;

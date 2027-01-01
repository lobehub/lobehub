import { createStaticStyles, cx, Flexbox } from '@lobehub/ui';
import { memo, useMemo } from 'react';

import { useFileStore } from '@/store/file';
import { densityVars } from '@/styles/densityVars';
import { type FileChunk } from '@/types/chunk';

import { TimestampedText } from '../TimestampedText';

const styles = createStaticStyles(({ css, cssVar }) => ({
  container: css`
    padding-block: ${densityVars.contentGap};
    padding-inline: 8px;
    border-block-end: 1px dashed ${cssVar.colorBorderSecondary};
    border-radius: 4px;

    &:hover {
      background: ${cssVar.colorFillTertiary};
    }
  `,
  text: css`
    font-size: ${densityVars.fontSize};
    line-height: 24px;
  `,
  title: css`
    font-size: 18px;
  `,
}));

type ChunkItemProps = FileChunk;

const ChunkItem = memo<ChunkItemProps>(({ metadata, text, type, id }) => {
  const highlightChunks = useFileStore((s) => s.highlightChunks);

  const typeClassName = useMemo(() => {
    switch (type) {
      default: {
        return styles.text;
      }
      case 'Title': {
        return styles.title;
      }
    }
  }, [type]);

  return (
    <Flexbox
      className={cx(styles.container, typeClassName)}
      onMouseEnter={() => {
        highlightChunks([id]);
      }}
      onMouseLeave={() => {
        highlightChunks([]);
      }}
    >
      <TimestampedText metadata={metadata} text={text} />
    </Flexbox>
  );
});

export default ChunkItem;

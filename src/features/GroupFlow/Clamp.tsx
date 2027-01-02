import { Button } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

const styles = stylex.create({
  clipped: {
    overflow: 'hidden',
    maskImage: 'linear-gradient(to bottom, black calc(100% - 28px), transparent)',
  },
  limit: (height: number) => ({ maxHeight: `${height}px` }),
  toggle: { paddingInline: 0 },
});

/** Text of any length in a place meant for a few lines: the start of it, the rest on demand. */
const Clamp = memo<{ children: ReactNode; maxHeight: number }>(({ children, maxHeight }) => {
  const { t } = useTranslation('agentGroup');
  const ref = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    // A little more than fits is shown rather than hidden behind a button.
    const measure = () => setOverflows(node.scrollHeight > maxHeight + 24);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [children, maxHeight]);

  const clipped = overflows && !open;

  return (
    <div data-clipped={clipped} data-testid={'flow-clamp'}>
      <div {...stylex.props(clipped && styles.clipped, clipped && styles.limit(maxHeight))}>
        <div ref={ref}>{children}</div>
      </div>
      {overflows && (
        <Button
          aria-expanded={open}
          size={'small'}
          variant={'text'}
          onClick={(event) => {
            event.stopPropagation();
            setOpen(!open);
          }}
          {...stylex.props(styles.toggle)}
        >
          {open ? t('flow.text.less') : t('flow.text.more')}
        </Button>
      )}
    </div>
  );
});

Clamp.displayName = 'FlowClamp';

export default Clamp;

import { type ReactNode, useRef } from 'react';

import { useDensity } from '@/styles/density';
import { sx } from '@/styles/sx';

import { bubbleStyles } from './bubbleStyles';
import { useSingleLine } from './useSingleLine';

/** The user bubble on its own, for a view that shows a user row without ChatItem. */
const UserBubble = ({ children }: { children: ReactNode }) => {
  const { compact } = useDensity();
  const ref = useRef<HTMLDivElement>(null);
  const singleLine = useSingleLine(ref, true);

  return (
    <div
      ref={ref}
      {...sx(
        bubbleStyles.bubble,
        compact && bubbleStyles.compact,
        singleLine && bubbleStyles.singleLine,
        { maxWidth: '100%', minWidth: 0 },
      )}
    >
      {children}
    </div>
  );
};

export default UserBubble;

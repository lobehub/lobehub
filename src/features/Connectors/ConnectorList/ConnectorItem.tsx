import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { LinkIcon } from 'lucide-react';
import { memo } from 'react';

import type { ConnectorWithTools } from '@/store/tool/slices/connector';
import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  // `.item:hover` outranked `.active`, so hovering the active row still shows the hover fill.
  active: {
    backgroundColor: {
      'default': cssVar.colorFillSecondary,
      ':hover': cssVar.colorFillTertiary,
    },
  },
  item: {
    cursor: 'pointer',

    display: 'flex',
    gap: '8px',
    alignItems: 'center',

    marginBlock: 0,
    marginInline: '4px',
    paddingBlock: '6px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderRadius: '6px',

    fontSize: '14px',

    backgroundColor: {
      'default': null,
      ':hover': cssVar.colorFillTertiary,
    },
  },
});

interface ConnectorItemProps {
  active?: boolean;
  connector: ConnectorWithTools;
  onClick: () => void;
}

const ConnectorItem = memo<ConnectorItemProps>(({ connector, active, onClick }) => {
  return (
    <div {...stylex.props(styles.item, active && styles.active)} onClick={onClick}>
      <LinkIcon size="1em" />
      <span style={{ flex: 1 }}>{connector.name}</span>
    </div>
  );
});

ConnectorItem.displayName = 'ConnectorItem';

export default ConnectorItem;

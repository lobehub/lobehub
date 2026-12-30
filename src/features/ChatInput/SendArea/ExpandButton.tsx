import { ActionIcon } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { Maximize2Icon, Minimize2Icon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatInputStore } from '@/features/ChatInput/store';
import { usePermission } from '@/hooks/usePermission';
import { useDensityTokens } from '@/styles/density';

import { composerHoverMarker } from '../markers.stylex';

const styles = stylex.create({
  revealOnComposerHover: {
    opacity: {
      default: null,
      [stylex.when.ancestor(':not(:hover)', composerHoverMarker)]: 0,
      [stylex.when.ancestor(':hover', composerHoverMarker)]: 1,
    },
  },
});

// Lucide draws Maximize2/Minimize2 corner to corner (18 of its 24 units) but
// Plus only 14, so at the Plus icon size the expand glyph reads ~30% larger
// than the `+` beside it. Shrink it to Plus's extent and thicken the stroke by
// the same ratio, so both glyphs are as wide and as heavy on screen.
const PLUS_GLYPH_SPAN = 14;
const EXPAND_GLYPH_SPAN = 18;
const LUCIDE_STROKE_WIDTH = 2;

const ExpandButton = memo(() => {
  const { t } = useTranslation('editor');
  const [expand, setExpand, editor] = useChatInputStore((s) => [s.expand, s.setExpand, s.editor]);
  const { allowed: canUseChatInputAction, reason } = usePermission('create_content');
  const { controlHeight, iconSize } = useDensityTokens();
  const glyphSize = Math.round((iconSize * PLUS_GLYPH_SPAN) / EXPAND_GLYPH_SPAN);

  return (
    <ActionIcon
      className={stylex.props(styles.revealOnComposerHover).className}
      disabled={!canUseChatInputAction}
      icon={expand ? Minimize2Icon : Maximize2Icon}
      size={{
        blockSize: controlHeight,
        borderRadius: controlHeight / 2,
        size: glyphSize,
        strokeWidth: (LUCIDE_STROKE_WIDTH * iconSize) / glyphSize,
      }}
      style={{
        zIndex: 10,
      }}
      title={
        canUseChatInputAction ? t(expand ? 'actions.expand.off' : 'actions.expand.on') : reason
      }
      onClick={() => {
        if (!canUseChatInputAction) return;
        setExpand?.(!expand);
        editor?.focus();
      }}
    />
  );
});

ExpandButton.displayName = 'ExpandButton';

export default ExpandButton;

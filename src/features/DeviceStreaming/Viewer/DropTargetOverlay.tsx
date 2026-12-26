import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { FileUpIcon, InfoIcon, MonitorIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { sx } from '@/styles/sx';

import type { DropTarget } from './client/ViewerClient';
import type { PictureGeometry, StagePoint } from './pictureGeometry';

/** Space a tag above its window needs; nearer the top it goes inside the window. */
const TAG_SPACE = 36;

const styles = stylex.create({
  hint: {
    position: 'absolute',
    insetBlockStart: '12px',
    insetInlineStart: '50%',
    zIndex: 4,
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    paddingBlock: '6px',
    paddingInline: '12px',
    borderRadius: '999px',
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowSecondary,
    transform: 'translateX(-50%)',
  },
  target: {
    position: 'absolute',
    zIndex: 4,
    borderRadius: '10px',
    pointerEvents: 'none',
    boxShadow: `0 0 0 2px ${cssVar.colorText}, 0 0 0 6px ${cssVar.colorBgContainer}`,
  },
  tag: {
    position: 'absolute',
    zIndex: 5,
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    paddingBlock: '4px',
    paddingInline: '12px',
    borderRadius: '999px',
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
    color: cssVar.colorBgContainer,
    backgroundColor: cssVar.colorText,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowSecondary,
  },
  tagText: { color: 'inherit', fontWeight: 600 },
});

interface DropTargetOverlayProps {
  deviceName: string;
  picture: PictureGeometry;
  /** Where the dragged files are, in the stage's coordinates. */
  pointer?: StagePoint;
  target?: DropTarget;
}

/**
 * While files are dragged over the streamed desktop: the window they would land in, outlined with
 * its app's name, or the desktop under the pointer. A Mac that cannot drop answers nothing, and then
 * only the hint shows where files go: to Downloads.
 */
const DropTargetOverlay = ({ deviceName, picture, pointer, target }: DropTargetOverlayProps) => {
  const { t } = useTranslation('device');
  const box = target?.rect && picture.box(target.rect);
  const tagAt = box
    ? {
        left: box.left + 8,
        top: box.top >= TAG_SPACE ? box.top - TAG_SPACE + 4 : box.top + 8,
      }
    : pointer && { left: pointer.x + 16, top: pointer.y + 16 };

  return (
    <>
      <div {...stylex.props(styles.hint)}>
        <Icon icon={InfoIcon} size={ICON_SIZE.sm} />
        <Text fontSize={12}>
          {target?.droppable
            ? t('streaming.files.dropOutside', { name: deviceName })
            : `${t('streaming.files.drop', { name: deviceName })} · ${t('streaming.files.dropDesc')}`}
        </Text>
      </div>
      {box && (
        <div
          {...sx(styles.target, {
            height: box.height,
            left: box.left,
            top: box.top,
            width: box.width,
          })}
        />
      )}
      {target?.droppable && tagAt && (
        <div {...sx(styles.tag, tagAt)}>
          <Icon icon={box ? FileUpIcon : MonitorIcon} size={ICON_SIZE.sm} />
          <Text fontSize={13} {...stylex.props(styles.tagText)}>
            {box && target.app
              ? t('streaming.files.dropInto', { app: target.app })
              : t('streaming.files.dropOnDesktop')}
          </Text>
        </div>
      )}
    </>
  );
};

export default DropTargetOverlay;

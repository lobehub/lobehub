'use client';

import { Center, Flexbox, Icon, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { FileImage, FileText, FileUpIcon, FolderIcon, FolderXIcon } from 'lucide-react';
import { type CSSProperties, memo, type ReactNode, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type DragOverlayDescKey,
  type DragOverlayIconKind,
  getSkippedDirectoriesToastKey,
  resolveDragOverlayState,
} from '@/components/DragUploadZone/dragOverlay';
import { useDragUploadContext } from '@/components/DragUploadZone/DragUploadProvider';
import {
  type DragContentKind,
  type DroppedLocalPath,
  type FolderUnsupportedReason,
  type SkippedDirectoriesEvent,
  useLocalDragUpload,
} from '@/components/DragUploadZone/useLocalDragUpload';
import { sx } from '@/styles/sx';

const BLOCK_SIZE = 32;
const ICON_SIZE = { size: 18, strokeWidth: 1.5 };
// The dashed outline sits this far inside the overlay edge.
const BORDER_INSET = 8;
const OVERLAY_ICONS_BY_KIND: Record<
  DragOverlayIconKind,
  readonly [typeof FileImage, typeof FileImage, typeof FileImage]
> = {
  default: [FileImage, FileUpIcon, FileText],
  folderBlocked: [FolderIcon, FolderXIcon, FolderIcon],
  folders: [FolderIcon, FolderIcon, FolderIcon],
  mixedLocalPath: [FolderIcon, FileUpIcon, FileText],
};

export type InputDragOverlayIconKind = DragOverlayIconKind;

export type InputDragOverlayDescKey = DragOverlayDescKey;

export const resolveInputDragOverlay = ({
  dragContentKind,
  enableLocalPathReference,
  folderUnsupportedReason,
}: {
  dragContentKind: DragContentKind;
  enableLocalPathReference: boolean;
  folderUnsupportedReason?: FolderUnsupportedReason;
}): { descKey: InputDragOverlayDescKey; iconKind: InputDragOverlayIconKind } => {
  const { descKey, iconKind } = resolveDragOverlayState({
    allowFolderUpload: false,
    dragContentKind,
    enabledFiles: true,
    enableLocalPathReference,
    folderUnsupportedReason,
  });

  return { descKey, iconKind };
};

const styles = stylex.create({
  container: { position: 'relative' },
  desc: {
    maxWidth: '320px',
    fontSize: '12px',
    lineHeight: '18px',
    color: cssVar.colorTextSecondary,
    textAlign: 'center',
  },
  icon: {
    flex: 'none',
    borderRadius: cssVar.borderRadius,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  overlay: {
    'pointerEvents': 'none',
    'position': 'absolute',
    'zIndex': 100,
    'inset': '0',
    'display': 'flex',
    'alignItems': 'center',
    'justifyContent': 'center',
    'backgroundColor': cssVar.colorBgElevated,
    'backgroundImage': 'none',
    '::before': {
      pointerEvents: 'none',
      content: "''",
      position: 'absolute',
      inset: `${BORDER_INSET}px`,
      borderWidth: '1px',
      borderStyle: 'dashed',
      borderColor: cssVar.colorTextTertiary,
      borderRadius: '12px',
    },
  },
});

interface InputDragUploadProps {
  children: ReactNode;
  disabled?: boolean;
  enableLocalPathReference?: boolean;
  folderUnsupportedReason?: FolderUnsupportedReason;
  onLocalPaths?: (paths: DroppedLocalPath[]) => void | Promise<void>;
  onUploadFiles: (files: File[]) => void | Promise<void>;
  /** Corner radius to match the wrapped input (default matches the composer). */
  radius?: number;
  style?: CSSProperties;
  uploadImagesDirectly?: boolean;
}

/**
 * Home composer drag-upload overlay. Unlike the shared `DragUploadZone` (a
 * floating card centered in whatever area it wraps), this overlay fills the
 * input's exact bounds with a gray translucent `filled` layer + dashed outline,
 * so it reads as the input itself lighting up as a drop target.
 */
const InputDragUpload = memo<InputDragUploadProps>(
  ({
    children,
    disabled = false,
    enableLocalPathReference = false,
    folderUnsupportedReason,
    onLocalPaths,
    onUploadFiles,
    radius = 20,
    style,
    uploadImagesDirectly = false,
  }) => {
    const { t } = useTranslation('components');
    const { isDraggingGlobally, dragContentKind } = useDragUploadContext();
    const handleDirectoriesSkipped = useCallback(
      ({ hasFiles }: SkippedDirectoriesEvent) => {
        toast.warning(t(getSkippedDirectoriesToastKey({ folderUnsupportedReason, hasFiles })));
      },
      [folderUnsupportedReason, t],
    );
    const { getContainerProps } = useLocalDragUpload({
      disabled,
      enableLocalPathReference,
      onDirectoriesSkipped: handleDirectoriesSkipped,
      onLocalPaths,
      onUploadFiles,
      uploadImagesDirectly,
    });

    const showOverlay = isDraggingGlobally && !disabled;
    const { descKey, iconKind } = useMemo(
      () =>
        resolveInputDragOverlay({
          dragContentKind,
          enableLocalPathReference,
          folderUnsupportedReason,
        }),
      [dragContentKind, enableLocalPathReference, folderUnsupportedReason],
    );
    const overlayIcons = OVERLAY_ICONS_BY_KIND[iconKind];

    return (
      <div {...sx(styles.container, style)} {...getContainerProps()}>
        {children}
        {showOverlay && (
          <div {...sx(styles.overlay, { borderRadius: radius })}>
            <Center gap={10}>
              <Flexbox horizontal gap={8}>
                {overlayIcons.map((IconComp, i) => (
                  <Center
                    className={stylex.props(styles.icon).className}
                    height={BLOCK_SIZE}
                    key={i}
                    width={BLOCK_SIZE}
                  >
                    <Icon icon={IconComp} size={ICON_SIZE} />
                  </Center>
                ))}
              </Flexbox>
              <div {...stylex.props(styles.desc)}>{t(descKey)}</div>
            </Center>
          </div>
        )}
      </div>
    );
  },
);

InputDragUpload.displayName = 'InputDragUpload';

export default InputDragUpload;

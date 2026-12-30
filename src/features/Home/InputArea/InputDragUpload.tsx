'use client';

import { Center, createStaticStyles, cssVar, Flexbox, Icon, toast } from '@lobehub/ui';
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

const styles = createStaticStyles(({ css }) => ({
  container: css`
    position: relative;
  `,
  desc: css`
    max-width: 320px;

    font-size: 12px;
    line-height: 18px;
    color: ${cssVar.colorTextSecondary};
    text-align: center;
  `,
  icon: css`
    flex: none;
    border-radius: ${cssVar.borderRadius};

    /* Flat, solid-fill tiles laid out in a row (not a folded/fanned stack). */
    color: ${cssVar.colorTextSecondary};
    background: ${cssVar.colorFillSecondary};
  `,
  overlay: css`
    pointer-events: none;

    position: absolute;
    z-index: 100;
    inset: 0;

    display: flex;
    align-items: center;
    justify-content: center;

    /* A solid gray layer laid over the input — it fills the exact input box, so
       its width/height always match. A thin dashed outline sits inside the edge
       to signal the drop target. */
    background: ${cssVar.colorBgElevated};

    &::before {
      pointer-events: none;
      content: '';

      position: absolute;
      inset: ${BORDER_INSET}px;

      border: 1px dashed ${cssVar.colorTextTertiary};
      border-radius: 12px;
    }
  `,
}));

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
      <div className={styles.container} style={style} {...getContainerProps()}>
        {children}
        {showOverlay && (
          <div className={styles.overlay} style={{ borderRadius: radius }}>
            <Center gap={10}>
              <Flexbox horizontal gap={8}>
                {overlayIcons.map((IconComp, i) => (
                  <Center className={styles.icon} height={BLOCK_SIZE} key={i} width={BLOCK_SIZE}>
                    <Icon icon={IconComp} size={ICON_SIZE} />
                  </Center>
                ))}
              </Flexbox>
              <div className={styles.desc}>{t(descKey)}</div>
            </Center>
          </div>
        )}
      </div>
    );
  },
);

InputDragUpload.displayName = 'InputDragUpload';

export default InputDragUpload;

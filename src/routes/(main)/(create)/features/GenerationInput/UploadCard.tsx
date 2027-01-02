'use client';

// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the svg inside lobe-ui Spin has no slot; a hover z-index must outrank the callers' inline one
import { ActionIcon, Block, createStaticStyles, Spin } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Plus, X } from 'lucide-react';
import type { ChangeEvent, CSSProperties } from 'react';
import { memo, useCallback, useRef, useState } from 'react';

import { ICON_SIZE } from '@/const/iconSize';
import Image from '@/libs/next/Image';
import { useUploadFilesValidation } from '@/routes/(main)/(create)/image/features/ConfigPanel/hooks/useUploadFilesValidation';
import { useFileStore } from '@/store/file';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import { uploadCardMarker } from './markers.stylex';

export type UploadData = string | { dimensions?: { height: number; width: number }; url: string };

const styles = stylex.create({
  addCircle: {
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: densityTokens['--lobe-density-icon-box'],
    height: densityTokens['--lobe-density-icon-box'],
    borderRadius: '50%',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorPrimary },
    backgroundColor: { 'default': cssVar.colorBgElevated, ':hover': cssVar.colorPrimaryBg },
    backgroundImage: 'none',
    boxShadow: {
      'default': `0 2px 8px rgb(0 0 0 / 15%), 0 0 0 1px ${cssVar.colorBorderSecondary}`,
      ':hover': `0 2px 8px rgb(0 0 0 / 15%), 0 0 0 1px ${cssVar.colorPrimary}`,
    },
    transition: `all ${cssVar.motionDurationMid} ease`,
  },
  closeButton: {
    position: 'absolute',
    zIndex: 10,
    insetBlockStart: '-6px',
    insetInlineEnd: '-6px',
    borderRadius: '50% !important',
    opacity: {
      default: '0 !important',
      [stylex.when.ancestor(':hover', uploadCardMarker)]: '1 !important',
    },
  },
  filledCard: {
    cursor: 'pointer',
    position: 'relative',
    flexShrink: 0,
    width: densityTokens['--lobe-density-thumbnail-size'],
    height: densityTokens['--lobe-density-thumbnail-size'],
    padding: '2px',
    borderRadius: '6px',
    transition: `all ${cssVar.motionDurationMid} ease`,
  },
  filledCardInner: {
    position: 'relative',
    overflow: 'hidden',
    width: '100%',
    height: '100%',
    borderRadius: '3px',
  },
  badge: {
    pointerEvents: 'none',
    position: 'absolute',
    zIndex: 4,
    insetBlockEnd: '4px',
    insetInlineStart: '4px',
    paddingBlock: '1px',
    paddingInline: '4px',
    borderRadius: '4px',
    fontSize: '10px',
    lineHeight: '14px',
    color: cssVar.colorWhite,
    backgroundColor: cssVar.colorBgMask,
    backgroundImage: 'none',
  },
  label: {
    paddingInline: '4px',
    fontSize: '10px',
    lineHeight: 1,
    color: cssVar.colorTextQuaternary,
    textAlign: 'center',
  },
  placeholderCard: {
    cursor: 'pointer',
    flexShrink: 0,
    width: densityTokens['--lobe-density-thumbnail-size'],
    height: densityTokens['--lobe-density-thumbnail-size'],
    borderRadius: '6px',
    color: cssVar.colorTextQuaternary,
  },
  uploadOverlay: {
    position: 'absolute',
    zIndex: 5,
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: '3px',
    backgroundColor: cssVar.colorBgMask,
    backgroundImage: 'none',
  },
});

const fallback = createStaticStyles(({ css, cssVar }) => ({
  // Callers stack the cards with an inline z-index, which only !important outranks.
  filledCard: css`
    &:hover {
      z-index: 99 !important;
    }
  `,
  uploadOverlay: css`
    /* The mask is a dark scrim in both themes, so the spinner needs a fixed
       white rather than a theme-following token. */
    svg {
      color: ${cssVar.colorWhite};
    }
  `,
}));

interface UploadCardProps {
  /** Short tag drawn on the filled preview, e.g. "Image 1" for prompt references. */
  badge?: string;
  /** Positions the card in its caller's layout; the card's own styles never set the same properties. */
  className?: string;
  imageUrl?: string | null;
  label?: string;
  /** Show an upload spinner overlay (for externally-managed batch uploads). */
  loading?: boolean;
  maxFileSize?: number;
  /** Allow selecting multiple files at once (requires `onUploadFiles`). */
  multiple?: boolean;
  onRemove: () => void;
  onUpload: (data: UploadData) => void;
  /**
   * Batch upload handler. When provided, file selection is delegated to the
   * parent (which uploads + lands all files together) instead of the card's
   * internal single-file upload, enabling multi-select.
   */
  onUploadFiles?: (files: File[]) => void | Promise<void>;
  style?: CSSProperties;
  variant?: 'card' | 'circle';
}

const UploadCard = memo<UploadCardProps>(
  ({
    badge,
    imageUrl,
    label,
    loading = false,
    onUpload,
    onUploadFiles,
    onRemove,
    maxFileSize,
    multiple = false,
    className,
    style,
    variant = 'card',
  }) => {
    const inputRef = useRef<HTMLInputElement>(null);
    const uploadWithProgress = useFileStore((s) => s.uploadWithProgress);
    const { validateFiles } = useUploadFilesValidation(undefined, maxFileSize);
    const [isUploading, setIsUploading] = useState(false);
    const [uploadPreview, setUploadPreview] = useState<string | null>(null);

    // Combine internal single-upload spinner with externally-driven batch loading.
    const uploading = isUploading || loading;

    const handleFileSelect = useCallback(() => {
      if (loading) return;
      inputRef.current?.click();
    }, [loading]);

    const handleFileChange = useCallback(
      async (e: ChangeEvent<HTMLInputElement>) => {
        // When a batch handler is provided, delegate all selected files to the
        // parent so multiple references can be uploaded and landed at once.
        if (onUploadFiles) {
          const files = Array.from(e.target.files ?? []);
          if (files.length === 0) return;
          await onUploadFiles(files);
          return;
        }

        const file = e.target.files?.[0];
        if (!file) return;

        if (maxFileSize && !validateFiles([file])) return;

        const previewUrl = URL.createObjectURL(file);
        setUploadPreview(previewUrl);
        setIsUploading(true);

        try {
          const result = await uploadWithProgress({
            file,
            ref: { type: 'generation' },
            onStatusUpdate: () => {},
            skipCheckFileType: true,
          });

          if (result?.url) {
            const data = result.dimensions
              ? { dimensions: result.dimensions, url: result.url }
              : result.url;
            onUpload(data);
          }
        } finally {
          URL.revokeObjectURL(previewUrl);
          setUploadPreview(null);
          setIsUploading(false);
        }
      },
      [maxFileSize, validateFiles, uploadWithProgress, onUpload, onUploadFiles],
    );

    const showPreview = uploadPreview || imageUrl;

    const fileInput = (
      <input
        accept="image/*"
        multiple={multiple}
        ref={inputRef}
        style={{ display: 'none' }}
        type="file"
        onChange={handleFileChange}
        onClick={(e) => {
          e.currentTarget.value = '';
        }}
      />
    );

    if (variant === 'circle' && !showPreview) {
      return (
        <>
          {fileInput}
          <div {...sx(styles.addCircle, className, style)} onClick={handleFileSelect}>
            <Plus size={ICON_SIZE.sm} />
          </div>
        </>
      );
    }

    if (showPreview) {
      return (
        <>
          {fileInput}
          <Block
            clickable
            {...sx(uploadCardMarker, styles.filledCard, fallback.filledCard, className, style)}
            variant={'outlined'}
            onClick={handleFileSelect}
          >
            <div {...stylex.props(styles.filledCardInner)}>
              <Image
                fill
                unoptimized
                alt=""
                src={uploadPreview || imageUrl!}
                style={{ objectFit: 'cover' }}
              />
              {badge && !uploading && <span {...stylex.props(styles.badge)}>{badge}</span>}
              {uploading && (
                <div {...sx(styles.uploadOverlay, fallback.uploadOverlay)}>
                  <Spin size="small" />
                </div>
              )}
            </div>
            {!uploading && (
              <ActionIcon
                glass
                className={stylex.props(styles.closeButton).className}
                icon={X}
                size={12}
                variant="outlined"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove();
                }}
              />
            )}
          </Block>
        </>
      );
    }

    return (
      <>
        {fileInput}
        <Block
          clickable
          align={'center'}
          {...sx(styles.placeholderCard, className, style)}
          gap={4}
          justify={'center'}
          variant={'filled'}
          onClick={handleFileSelect}
        >
          <Plus size={ICON_SIZE.xl} />
          {label && <span {...stylex.props(styles.label)}>{label}</span>}
        </Block>
      </>
    );
  },
);

UploadCard.displayName = 'UploadCard';

export default UploadCard;

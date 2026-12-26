'use client';

import { ActionIcon, Block, createStaticStyles, cssVar, cx, Spin } from '@lobehub/ui';
import { Plus, X } from 'lucide-react';
import type { ChangeEvent, CSSProperties } from 'react';
import { memo, useCallback, useRef, useState } from 'react';

import { ICON_SIZE } from '@/const/iconSize';
import Image from '@/libs/next/Image';
import { useUploadFilesValidation } from '@/routes/(main)/(create)/image/features/ConfigPanel/hooks/useUploadFilesValidation';
import { useFileStore } from '@/store/file';
import { densityVars } from '@/styles/densityVars';

export type UploadData = string | { dimensions?: { height: number; width: number }; url: string };

export const uploadCardStyles = createStaticStyles(({ css }) => ({
  addCircle: css`
    cursor: pointer;

    display: flex;
    align-items: center;
    justify-content: center;

    width: ${densityVars.iconBox};
    height: ${densityVars.iconBox};
    border-radius: 50%;

    color: ${cssVar.colorTextSecondary};

    background: ${cssVar.colorBgElevated};
    box-shadow:
      0 2px 8px rgb(0 0 0 / 15%),
      0 0 0 1px ${cssVar.colorBorderSecondary};

    transition: all ${cssVar.motionDurationMid} ease;

    &:hover {
      color: ${cssVar.colorPrimary};
      background: ${cssVar.colorPrimaryBg};
      box-shadow:
        0 2px 8px rgb(0 0 0 / 15%),
        0 0 0 1px ${cssVar.colorPrimary};
    }
  `,
  closeButton: css`
    position: absolute;
    z-index: 10;
    inset-block-start: -6px;
    inset-inline-end: -6px;

    border-radius: 50% !important;
  `,
  filledCard: css`
    cursor: pointer;

    position: relative;

    flex-shrink: 0;

    width: ${densityVars.thumbnailSize};
    height: ${densityVars.thumbnailSize};
    padding: 2px;
    border-radius: 6px;

    transition: all ${cssVar.motionDurationMid} ease;

    .upload-card-close {
      opacity: 0 !important;
    }

    &:hover {
      z-index: 99 !important;

      .upload-card-close {
        opacity: 1 !important;
      }
    }
  `,
  filledCardInner: css`
    position: relative;

    overflow: hidden;

    width: 100%;
    height: 100%;
    border-radius: 3px;
  `,
  badge: css`
    pointer-events: none;

    position: absolute;
    z-index: 4;
    inset-block-end: 4px;
    inset-inline-start: 4px;

    padding-block: 1px;
    padding-inline: 4px;
    border-radius: 4px;

    font-size: 10px;
    line-height: 14px;
    color: ${cssVar.colorWhite};

    background: ${cssVar.colorBgMask};
  `,
  label: css`
    padding-inline: 4px;

    font-size: 10px;
    line-height: 1;
    color: ${cssVar.colorTextQuaternary};
    text-align: center;
  `,
  placeholderCard: css`
    cursor: pointer;

    flex-shrink: 0;

    width: ${densityVars.thumbnailSize};
    height: ${densityVars.thumbnailSize};
    border-radius: 6px;

    color: ${cssVar.colorTextQuaternary};
  `,
  uploadOverlay: css`
    position: absolute;
    z-index: 5;
    inset: 0;

    display: flex;
    align-items: center;
    justify-content: center;

    border-radius: 3px;

    background: ${cssVar.colorBgMask};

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
  className?: string;
  closeClassName?: string;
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
    closeClassName,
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
          <div
            className={`${uploadCardStyles.addCircle} ${className || ''}`}
            style={style}
            onClick={handleFileSelect}
          >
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
            className={cx(uploadCardStyles.filledCard, className)}
            style={style}
            variant={'outlined'}
            onClick={handleFileSelect}
          >
            <div className={uploadCardStyles.filledCardInner}>
              <Image
                fill
                unoptimized
                alt=""
                src={uploadPreview || imageUrl!}
                style={{ objectFit: 'cover' }}
              />
              {badge && !uploading && <span className={uploadCardStyles.badge}>{badge}</span>}
              {uploading && (
                <div className={uploadCardStyles.uploadOverlay}>
                  <Spin size="small" />
                </div>
              )}
            </div>
            {!uploading && (
              <ActionIcon
                glass
                className={cx(uploadCardStyles.closeButton, closeClassName, 'upload-card-close')}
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
          className={cx(uploadCardStyles.placeholderCard, className)}
          gap={4}
          justify={'center'}
          style={style}
          variant={'filled'}
          onClick={handleFileSelect}
        >
          <Plus size={ICON_SIZE.xl} />
          {label && <span className={uploadCardStyles.label}>{label}</span>}
        </Block>
      </>
    );
  },
);

UploadCard.displayName = 'UploadCard';

export default UploadCard;

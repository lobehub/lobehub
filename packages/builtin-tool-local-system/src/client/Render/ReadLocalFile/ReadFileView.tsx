import { useToolRenderCapabilities } from '@lobechat/shared-tool-ui';
import {
  ToolResult,
  ToolResultImages,
  ToolResultSection,
} from '@lobechat/shared-tool-ui/tool-result';
import type { ReadFileState } from '@lobechat/tool-runtime';
// oxlint-disable-next-line stylex-migration/no-emotion-styles -- shiki's highlighted pre / code / .line spans take no className
import { ActionIcon, createStaticStyles, Flexbox, Markdown, SyntaxHighlighter } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ExternalLink, FolderOpen, SquareArrowOutUpRight } from 'lucide-react';
import type { CSSProperties } from 'react';
import React, { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { InlineHtmlPreview, isHtmlFile } from '@/components/HtmlPreview';
import { useOpenEditedFile } from '@/features/Conversation/Messages/EditedFilesCard/useOpenEditedFile';

import { stripFinalLineTerminator } from './buildReadFileState';
import { readFileCardMarker } from './markers.stylex';

const styles = stylex.create({
  actions: {
    cursor: 'pointer',
    color: cssVar.colorTextTertiary,
    opacity: { default: 0, [stylex.when.ancestor(':hover', readFileCardMarker)]: 1 },
    transition: `opacity 0.2s ${cssVar.motionEaseInOut}`,
  },
});

const fallback = createStaticStyles(({ css, cssVar }) => ({
  // Gutter drawn with a CSS counter on shiki's `.line` spans, so the numbers
  // never get copied along with the code. `&&` outranks the highlighter's own
  // `.line` padding.
  lineNumbers: css`
    && pre code {
      counter-reset: read-file-line var(--read-file-line-offset);
    }

    && pre code .line {
      counter-increment: read-file-line;
      position: relative;
      padding-inline-start: calc(var(--read-file-gutter) + 16px + 12px);
    }

    && pre code .line::before {
      content: counter(read-file-line);
      user-select: none;

      position: absolute;
      inset-inline-start: 16px;

      width: var(--read-file-gutter);

      color: ${cssVar.colorTextQuaternary};
      text-align: end;
    }

    /* Blank lines render as empty spans; give them a line box so they keep
       their row and number. */
    && pre code .line:empty::after {
      content: ' ';
    }
  `,
}));

interface ReadFileViewProps extends ReadFileState {
  /** 1-based number of the first line in `content`, seeds the gutter. */
  firstLineNumber?: number;
  /** The file lives in the cloud sandbox rather than on a local filesystem. */
  sandboxBacked?: boolean;
}

const ReadFileView = memo<ReadFileViewProps>(
  ({
    filename: filenameProp,
    path,
    fileType,
    content,
    images,
    firstLineNumber = 1,
    sandboxBacked = false,
  }) => {
    const { t } = useTranslation('tool');
    const { openFile, openFolder, displayRelativePath } = useToolRenderCapabilities();
    const resolveOpenInPanel = useOpenEditedFile();
    const filename = filenameProp || path.split('/').pop() || path;

    const code = useMemo(() => stripFinalLineTerminator(content), [content]);

    const lineNumberVars = useMemo(() => {
      const lastLine = firstLineNumber + code.split('\n').length - 1;
      return {
        '--read-file-gutter': `${String(lastLine).length}ch`,
        '--read-file-line-offset': firstLineNumber - 1,
      } as CSSProperties;
    }, [code, firstLineNumber]);

    // Reading an image is best shown as the image itself: no card, no header, no path.
    if (images && images.length > 0) {
      return <ToolResultImages alt={filename} images={images.map(({ url }) => ({ url }))} />;
    }

    const isHtml = isHtmlFile({ fileName: filename, fileType, path });
    const isMarkdown = fileType === 'md';

    const openInPanel = resolveOpenInPanel({ kind: 'modified', path, sandboxBacked });

    const handleOpenFile = openFile
      ? (e: React.MouseEvent) => {
          e.stopPropagation();
          openFile(path);
        }
      : undefined;

    const handleOpenFolder = openFolder
      ? (e: React.MouseEvent) => {
          e.stopPropagation();
          openFolder(path);
        }
      : undefined;

    const displayPath = displayRelativePath ? displayRelativePath(path) : path;

    const actions = (openInPanel || handleOpenFile || handleOpenFolder) && (
      <Flexbox horizontal className={stylex.props(styles.actions).className} flex={'none'} gap={2}>
        {openInPanel && (
          <ActionIcon
            icon={SquareArrowOutUpRight}
            size="small"
            title={t('localFiles.openInPanel')}
            onClick={(e) => {
              e.stopPropagation();
              openInPanel();
            }}
          />
        )}
        {handleOpenFile && (
          <ActionIcon
            icon={ExternalLink}
            size="small"
            title={t('localFiles.openFile')}
            onClick={handleOpenFile}
          />
        )}
        {handleOpenFolder && (
          <ActionIcon
            icon={FolderOpen}
            size="small"
            title={t('localFiles.openFolder')}
            onClick={handleOpenFolder}
          />
        )}
      </Flexbox>
    );

    // The inspector header already names the file, so the card only carries its path.
    return (
      <ToolResult className={stylex.props(readFileCardMarker).className}>
        <ToolResultSection
          action={actions}
          flush={isHtml}
          label={<span title={path}>{displayPath}</span>}
          maxHeight={isHtml ? false : undefined}
        >
          {isHtml ? (
            <Flexbox height={240}>
              <InlineHtmlPreview content={content} />
            </Flexbox>
          ) : isMarkdown ? (
            <Markdown variant={'chat'}>{content}</Markdown>
          ) : (
            // The bare highlighter: `Highlighter` trims its input, which would
            // strip the first line's indentation and misalign the gutter.
            <SyntaxHighlighter
              className={fallback.lineNumbers}
              language={fileType || 'text'}
              style={lineNumberVars}
              variant={'borderless'}
            >
              {code}
            </SyntaxHighlighter>
          )}
        </ToolResultSection>
      </ToolResult>
    );
  },
);

export default ReadFileView;

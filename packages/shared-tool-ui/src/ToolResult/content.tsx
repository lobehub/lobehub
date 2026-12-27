'use client';

import { CodeDiff, type CodeDiffProps, Highlighter, Markdown, PatchDiff } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import { AnsiText } from './AnsiText';
import { ToolResultSection, type ToolResultSectionProps } from './ToolResult';

const styles = stylex.create({
  diff: { paddingBlock: '4px' },
  error: { color: cssVar.colorError },
  output: {
    margin: '0',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    lineHeight: 1.6,
    color: cssVar.colorTextSecondary,
    wordBreak: 'break-word',
    whiteSpace: 'pre-wrap',
  },
});

type SectionProps = Pick<ToolResultSectionProps, 'action' | 'follow' | 'label' | 'maxHeight'>;

export interface ToolResultCodeProps extends SectionProps {
  /** The code is still being written. */
  animated?: boolean;
  children: string;
  language?: string;
}

/** Source, a command, a query: anything worth highlighting. */
export const ToolResultCode = memo<ToolResultCodeProps>(
  ({ animated, children, language = 'text', ...section }) => (
    <ToolResultSection {...section}>
      <Highlighter
        wrap
        animated={animated}
        language={language}
        showLanguage={false}
        style={{ borderRadius: 0 }}
        styles={{ content: { padding: 0 } }}
        variant={'borderless'}
      >
        {children}
      </Highlighter>
    </ToolResultSection>
  ),
);

ToolResultCode.displayName = 'ToolResultCode';

export interface ToolResultOutputProps extends SectionProps {
  children: string;
  /** What the program wrote about its failure. */
  error?: boolean;
}

/** What a program printed, terminal colors kept. */
export const ToolResultOutput = memo<ToolResultOutputProps>(({ children, error, ...section }) => (
  <ToolResultSection {...section}>
    <pre {...stylex.props(styles.output, error && styles.error)}>
      <AnsiText text={children} />
    </pre>
  </ToolResultSection>
));

ToolResultOutput.displayName = 'ToolResultOutput';

export interface ToolResultTextProps extends SectionProps {
  animated?: boolean;
  children: string;
}

/** Prose for or from a model: an instruction, a reply, a page. */
export const ToolResultText = memo<ToolResultTextProps>(({ animated, children, ...section }) => (
  <ToolResultSection {...section}>
    <Markdown animated={animated} style={{ overflow: 'unset' }} variant={'chat'}>
      {children}
    </Markdown>
  </ToolResultSection>
));

ToolResultText.displayName = 'ToolResultText';

export type ToolResultDiffProps = SectionProps &
  (
    | { fileName: string; language?: string; patch: string }
    | (Pick<CodeDiffProps, 'newContent' | 'oldContent'> & {
        fileName: string;
        language?: string;
        patch?: undefined;
      })
  );

/** A change to a file. The title row carries the file name and the line counts. */
export const ToolResultDiff = memo<ToolResultDiffProps>(
  ({ action, label, maxHeight = 400, ...diff }) => {
    if (diff.patch === undefined && diff.newContent === diff.oldContent) return null;

    return (
      <ToolResultSection flush action={action} label={label} maxHeight={maxHeight}>
        <div {...stylex.props(styles.diff)}>
          {diff.patch === undefined ? (
            <CodeDiff
              fileName={diff.fileName}
              language={diff.language}
              newContent={diff.newContent}
              oldContent={diff.oldContent}
              showHeader={false}
              variant={'borderless'}
              viewMode={'unified'}
            />
          ) : (
            <PatchDiff
              fileName={diff.fileName}
              language={diff.language}
              patch={diff.patch}
              showHeader={false}
              variant={'borderless'}
              viewMode={'unified'}
            />
          )}
        </div>
      </ToolResultSection>
    );
  },
);

ToolResultDiff.displayName = 'ToolResultDiff';

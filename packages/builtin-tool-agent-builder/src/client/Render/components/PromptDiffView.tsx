'use client';

import {
  ToolResult,
  ToolResultDiff,
  ToolResultEmpty,
  ToolResultSection,
} from '@lobechat/shared-tool-ui/tool-result';
import { ActionIcon, CopyButton, Flexbox, TooltipGroup } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { Maximize2, Minimize2 } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

const COLLAPSED_MAX_HEIGHT = 280;

/**
 * Prompts are not files, so the "No newline at end of file" marker CodeDiff emits
 * for content without a trailing newline is pure noise. Worse, when only one side
 * ends with a newline the last line shows up as deleted + re-added. Normalising
 * both sides to end with exactly one newline keeps the diff about the words.
 */
const withTrailingNewline = (value: string) =>
  value === '' || value.endsWith('\n') ? value : `${value}\n`;

const styles = stylex.create({
  prompt: { lineHeight: 1.6, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' },
});

export interface PromptDiffViewProps {
  /**
   * The prompt after the update. Empty string means the prompt was cleared.
   */
  newPrompt?: string;
  /**
   * The prompt before the update. `undefined` means the tool result predates
   * `previousPrompt` being recorded, in which case only the new prompt is shown.
   */
  previousPrompt?: string;
}

const PromptDiffView = memo<PromptDiffViewProps>(({ newPrompt = '', previousPrompt }) => {
  const { t } = useTranslation('plugin');
  const [expanded, setExpanded] = useState(false);

  const isUnchanged = previousPrompt === newPrompt;

  if (isUnchanged || !newPrompt)
    return (
      <ToolResult>
        <ToolResultEmpty>
          {t(
            isUnchanged
              ? 'builtins.builtin-agent-builder.render.updatePrompt.unchanged'
              : 'builtins.builtin-agent-builder.render.updatePrompt.cleared',
          )}
        </ToolResultEmpty>
        {!isUnchanged && previousPrompt && (
          <ToolResultDiff
            fileName={'prompt.md'}
            language={'markdown'}
            newContent={''}
            oldContent={withTrailingNewline(previousPrompt)}
          />
        )}
      </ToolResult>
    );

  const maxHeight = expanded ? false : COLLAPSED_MAX_HEIGHT;
  const actions = (
    <TooltipGroup>
      <Flexbox horizontal align={'center'} gap={2}>
        <CopyButton
          content={newPrompt}
          size={'small'}
          title={t('builtins.builtin-agent-builder.render.updatePrompt.copy')}
        />
        <ActionIcon
          icon={expanded ? Minimize2 : Maximize2}
          size={'small'}
          title={t(
            expanded
              ? 'builtins.builtin-agent-builder.render.updatePrompt.collapse'
              : 'builtins.builtin-agent-builder.render.updatePrompt.expand',
          )}
          onClick={() => setExpanded((value) => !value)}
        />
      </Flexbox>
    </TooltipGroup>
  );
  const label = t('builtins.builtin-agent-builder.render.updatePrompt.newPrompt', {
    count: newPrompt.length,
  });

  return (
    <ToolResult>
      {previousPrompt === undefined ? (
        <ToolResultSection action={actions} label={label} maxHeight={maxHeight}>
          <div {...stylex.props(styles.prompt)}>{newPrompt}</div>
        </ToolResultSection>
      ) : (
        <ToolResultDiff
          action={actions}
          fileName={'prompt.md'}
          label={label}
          language={'markdown'}
          maxHeight={maxHeight}
          newContent={withTrailingNewline(newPrompt)}
          oldContent={withTrailingNewline(previousPrompt)}
        />
      )}
    </ToolResult>
  );
});

PromptDiffView.displayName = 'PromptDiffView';

export default PromptDiffView;

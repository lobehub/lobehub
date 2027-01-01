import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import { getGoalCommand, isGoalCommandFailed } from '@lobechat/shared-tool-ui/goal-command';
import { Icon } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { ChevronRight } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { pluginHelpers, useToolStore } from '@/store/tool';
import { toolSelectors } from '@/store/tool/selectors';

import { getBuiltinApiLabel, getToolDisplayName } from '../../toolDisplayNames';
import { extractToolKeyword, getShellCommandTitle, isCommandKeyword } from './extractToolKeyword';

interface ToolTitleProps {
  apiName: string;
  args?: Record<string, unknown>;
  identifier: string;
  isAborted?: boolean;
  isLoading?: boolean;
  /** Waits for approval, or was declined: neither running nor done. */
  isNotRun?: boolean;
  partialArgs?: Record<string, unknown>;
  /** The settled tool result, so a failed goal command is not titled as done. */
  result?: { error?: unknown; state?: any };
}

const isCJK = (value: string) => /[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/.test(value);

/**
 * Collapsed tool row title, in the same row as every expanded Inspector so that
 * opening a call never restyles its title. A command with a step description
 * shows that alone: the action ("执行代码") adds nothing next to "恢复登录态".
 */
const ToolTitle = memo<ToolTitleProps>(
  ({ identifier, apiName, args, partialArgs, isLoading, isAborted, isNotRun, result }) => {
    const { t } = useTranslation('plugin');

    const pluginMeta = useToolStore(toolSelectors.getMetaById(identifier), isEqual);
    const pluginTitle = pluginHelpers.getPluginTitle(pluginMeta);

    // Builtin (and hetero-agent) tools have per-API action labels under
    // `builtins.<identifier>.apiName.<apiName>`; everything else falls back to
    // the workflow-summary display name (MCP short labels / title-cased
    // apiName), prefixed with the plugin title when we actually know it.
    const actionLabel = getBuiltinApiLabel(
      (key) => t(key as any, { defaultValue: '' }) as string,
      identifier,
      apiName,
      isLoading ? 'running' : isNotRun || isAborted ? 'notRun' : 'settled',
    );

    const effectiveArgs = args ?? partialArgs;
    const keyword = useMemo(() => extractToolKeyword(effectiveArgs), [effectiveArgs]);
    const commandTitle = useMemo(() => getShellCommandTitle(effectiveArgs), [effectiveArgs]);

    // Only command step descriptions can replace the action. Resource titles,
    // queries, and paths can also contain CJK text but do not say what the tool
    // is doing (for example, creating versus updating a Linear issue).
    const hasCommand = ['command', 'cmd', 'script'].some(
      (key) => typeof effectiveArgs?.[key] === 'string' && effectiveArgs[key].trim(),
    );
    const isStandaloneDescription =
      hasCommand &&
      !!keyword &&
      isCJK(keyword) &&
      keyword === extractToolKeyword({ description: effectiveArgs?.description });

    // `/goal` in a CLI agent conversation creates and plans the goal through
    // `lh` — that step reads as the goal step, not "执行命令 <description>".
    const goalCommand = useMemo(
      () =>
        typeof effectiveArgs?.command === 'string'
          ? getGoalCommand(effectiveArgs.command)
          : undefined,
      [effectiveArgs],
    );
    if (goalCommand) {
      const goalTitle = goalCommand.kind === 'create' ? goalCommand.title : undefined;
      // Same rule as the expanded GoalCommandInspector, so the collapsed row
      // never says "Goal created" next to a failed status.
      const failed = !isLoading && isGoalCommandFailed(result);
      const status = isLoading ? 'loading' : failed ? 'failed' : 'completed';
      return (
        <InspectorRow
          active={isLoading}
          muted={isAborted}
          subject={goalTitle}
          title={t(`builtins.goalCommand.${goalCommand.kind}.${status}`)}
        />
      );
    }

    // An undescribed shell command reads as what it does ("读取 app.ts"); the
    // exact command line stays one click away in the expanded row.
    if (commandTitle) {
      return (
        <InspectorRow
          active={isLoading}
          muted={isAborted}
          subject={commandTitle.subject}
          title={t(`builtins.shellCommand.${commandTitle.action}`)}
        />
      );
    }

    if (isStandaloneDescription)
      return <InspectorRow active={isLoading} muted={isAborted} subject={keyword} />;

    return (
      <InspectorRow
        active={isLoading}
        code={isCommandKeyword(effectiveArgs)}
        muted={isAborted}
        subject={keyword}
        title={
          actionLabel || (
            <>
              {pluginTitle && (
                <>
                  <span>{pluginTitle}</span>
                  <Icon icon={ChevronRight} />
                </>
              )}
              <span>{getToolDisplayName(apiName, { identifier, isRunning: isLoading })}</span>
            </>
          )
        }
      />
    );
  },
);

export default ToolTitle;

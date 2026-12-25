'use client';

import type { RunCommandState } from '@lobechat/tool-runtime';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { cx, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowRight, Check, Laptop, Minus, Plus, X } from 'lucide-react';
import { memo, type ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { FilePathDisplay } from '../../components/FilePathDisplay';
import { inspectorTextStyles, shinyTextStyles } from '../../styles';
import {
  type DeviceCommand,
  parseDeviceEditDiff,
  stripRemotePrefix,
} from '../../utils/deviceCommand';
import { getRunCommandStdout } from '../../utils/runCommand';
import { formatReadLineRange } from '../ReadLocalFile/formatLineRange';

const styles = stylex.create({
  arrow: { flexShrink: 0, marginInline: '6px', color: cssVar.colorTextQuaternary },
  badge: {
    flexShrink: 0,
    marginInlineStart: '6px',
    fontSize: '12px',
    color: cssVar.colorTextDescription,
  },
  chip: {
    overflow: 'hidden',
    display: 'inline-flex',
    flexShrink: 1,
    gap: '6px',
    alignItems: 'center',
    minWidth: '0',
    marginInlineStart: '6px',
    paddingBlock: '2px',
    paddingInline: '10px',
    borderRadius: '999px',
    fontSize: '12px',
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  command: {
    overflow: 'hidden',
    minWidth: '0',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  labelGap: { marginInlineEnd: '6px' },
  leadingIcon: { flexShrink: 0, marginInlineEnd: '6px', color: cssVar.colorTextDescription },
  separator: { marginInline: '2px', color: cssVar.colorTextQuaternary },
  statusIcon: { flexShrink: 0, marginInlineStart: '4px' },
});

export interface DeviceCommandInspectorProps extends BuiltinInspectorProps<
  { command?: string; description?: string },
  RunCommandState
> {
  deviceCommand: DeviceCommand;
}

const isSettledFailure = (pluginState?: RunCommandState | null, hasError?: boolean): boolean => {
  if (hasError) return true;
  if (!pluginState) return false;
  if (pluginState.success === false) return true;
  return typeof pluginState.exitCode === 'number' && pluginState.exitCode !== 0;
};

const isSettledSuccess = (pluginState?: RunCommandState | null): boolean => {
  if (!pluginState) return false;
  return pluginState.success === true || pluginState.exitCode === 0;
};

/**
 * Clean collapsed inspector row for `lh device exec|read|edit|write|cp|use`
 * shell calls. Strips the remote CLI boilerplate (`lh device exec <id> --`)
 * and presents file reads/edits/writes with the same visual language as native
 * file tools.
 */
export const DeviceCommandInspector = memo<DeviceCommandInspectorProps>(
  ({ args, deviceCommand, isArgumentsStreaming, isLoading, partialArgs, pluginState, result }) => {
    const { t } = useTranslation('plugin');
    const inFlight = !!(isArgumentsStreaming || isLoading);
    const failed = !inFlight && isSettledFailure(pluginState, Boolean(result?.error));
    const hasResult =
      !inFlight &&
      (pluginState?.success !== undefined ||
        pluginState?.exitCode !== undefined ||
        Boolean(result?.error));

    const editDiff = useMemo(() => {
      if (deviceCommand.kind !== 'edit' || inFlight || failed) return undefined;
      const output = getRunCommandStdout(pluginState, result?.content);
      return parseDeviceEditDiff(output, {
        filePath: deviceCommand.path,
        newString: deviceCommand.newString,
        oldString: deviceCommand.oldString,
      });
    }, [deviceCommand, failed, inFlight, pluginState, result?.content]);

    const readLineRange = useMemo(() => {
      if (deviceCommand.kind !== 'read') return undefined;
      return formatReadLineRange({
        limit: deviceCommand.limit,
        offset: deviceCommand.offset,
      });
    }, [deviceCommand]);

    const leadingIcon = (
      <Laptop className={stylex.props(styles.leadingIcon).className} size="1em" />
    );

    if (deviceCommand.kind === 'exec') {
      const label = t('builtins.deviceCommand.exec' as any);
      const description =
        args?.description || partialArgs?.description || deviceCommand.command || undefined;

      return (
        <div className={inspectorTextStyles.root}>
          {leadingIcon}
          <span className={cx(inFlight && shinyTextStyles.shinyText)}>
            {description ? `${label}:` : label}
          </span>
          {description && (
            <span {...stylex.props(styles.chip)}>
              <span {...stylex.props(styles.command)}>{description}</span>
            </span>
          )}
          {hasResult ? (
            !failed && isSettledSuccess(pluginState) ? (
              <Check
                className={stylex.props(styles.statusIcon).className}
                color={cssVar.colorSuccess}
                size="1em"
              />
            ) : (
              <X
                className={stylex.props(styles.statusIcon).className}
                color={cssVar.colorError}
                size="1em"
              />
            )
          ) : null}
        </div>
      );
    }

    if (deviceCommand.kind === 'read') {
      const label = t('builtins.deviceCommand.read' as any);
      const primaryPath = deviceCommand.paths[0] || '';
      const extraCount = Math.max(0, deviceCommand.paths.length - 1);

      return (
        <div className={inspectorTextStyles.root}>
          {leadingIcon}
          <span
            className={cx(
              inFlight && shinyTextStyles.shinyText,
              primaryPath && stylex.props(styles.labelGap).className,
            )}
          >
            {primaryPath ? `${label}:` : label}
          </span>
          {primaryPath && <FilePathDisplay filePath={primaryPath} />}
          {readLineRange && <span {...stylex.props(styles.badge)}>({readLineRange})</span>}
          {extraCount > 0 && <span {...stylex.props(styles.badge)}>+{extraCount}</span>}
          {failed && (
            <X
              className={stylex.props(styles.statusIcon).className}
              color={cssVar.colorError}
              size="1em"
            />
          )}
        </div>
      );
    }

    if (deviceCommand.kind === 'edit') {
      const label = t('builtins.deviceCommand.edit' as any);
      const filePath = deviceCommand.path;
      const statsParts: ReactNode[] = [];

      if (editDiff && editDiff.linesAdded > 0) {
        statsParts.push(
          <Text code as={'span'} color={cssVar.colorSuccess} fontSize={12} key="added">
            <Icon icon={Plus} />
            {editDiff.linesAdded}
          </Text>,
        );
      }
      if (editDiff && editDiff.linesDeleted > 0) {
        statsParts.push(
          <Text code as={'span'} color={cssVar.colorError} fontSize={12} key="deleted">
            <Icon icon={Minus} />
            {editDiff.linesDeleted}
          </Text>,
        );
      }

      return (
        <div className={inspectorTextStyles.root}>
          {leadingIcon}
          <span
            className={cx(
              inFlight && shinyTextStyles.shinyText,
              filePath && stylex.props(styles.labelGap).className,
            )}
          >
            {filePath ? `${label}:` : label}
          </span>
          {filePath && <FilePathDisplay filePath={filePath} />}
          {statsParts.length > 0 && (
            <>
              {' '}
              {statsParts.map((part, index) => (
                <span key={index}>
                  {index > 0 && <span {...stylex.props(styles.separator)}> / </span>}
                  {part}
                </span>
              ))}
            </>
          )}
          {failed && (
            <X
              className={stylex.props(styles.statusIcon).className}
              color={cssVar.colorError}
              size="1em"
            />
          )}
        </div>
      );
    }

    if (deviceCommand.kind === 'write') {
      const label = t('builtins.deviceCommand.write' as any);
      const filePath = deviceCommand.path;

      return (
        <div className={inspectorTextStyles.root}>
          {leadingIcon}
          <span
            className={cx(
              inFlight && shinyTextStyles.shinyText,
              filePath && stylex.props(styles.labelGap).className,
            )}
          >
            {filePath ? `${label}:` : label}
          </span>
          {filePath && <FilePathDisplay filePath={filePath} />}
          {failed && (
            <X
              className={stylex.props(styles.statusIcon).className}
              color={cssVar.colorError}
              size="1em"
            />
          )}
        </div>
      );
    }

    if (deviceCommand.kind === 'cp') {
      const label = t('builtins.deviceCommand.cp' as any);
      const src = stripRemotePrefix(deviceCommand.src);
      const dst = stripRemotePrefix(deviceCommand.dst);

      return (
        <div className={inspectorTextStyles.root}>
          {leadingIcon}
          <span
            className={cx(
              inFlight && shinyTextStyles.shinyText,
              src && stylex.props(styles.labelGap).className,
            )}
          >
            {src ? `${label}:` : label}
          </span>
          {src && <FilePathDisplay filePath={src} />}
          {dst && (
            <>
              <ArrowRight className={stylex.props(styles.arrow).className} size="0.9em" />
              <FilePathDisplay filePath={dst} />
            </>
          )}
          {failed && (
            <X
              className={stylex.props(styles.statusIcon).className}
              color={cssVar.colorError}
              size="1em"
            />
          )}
        </div>
      );
    }

    // `lh device use`
    const label = t('builtins.deviceCommand.use' as any);
    const target = deviceCommand.cwd || deviceCommand.deviceId;
    return (
      <div className={inspectorTextStyles.root}>
        {leadingIcon}
        <span className={cx(inFlight && shinyTextStyles.shinyText)}>
          {target ? `${label}:` : label}
        </span>
        {target && (
          <span {...stylex.props(styles.chip)}>
            <span {...stylex.props(styles.command)}>{target}</span>
          </span>
        )}
        {failed && (
          <X
            className={stylex.props(styles.statusIcon).className}
            color={cssVar.colorError}
            size="1em"
          />
        )}
      </div>
    );
  },
);

DeviceCommandInspector.displayName = 'DeviceCommandInspector';

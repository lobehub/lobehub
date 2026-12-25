'use client';

import type { RunCommandState } from '@lobechat/tool-runtime';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Block, CodeDiff, Flexbox, Highlighter, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import path from 'path-browserify-esm';
import { memo, useMemo } from 'react';

import {
  type DeviceCommand,
  parseDeviceEditDiff,
  parseDeviceReadOutput,
} from '../../utils/deviceCommand';
import { getRunCommandStdout } from '../../utils/runCommand';
import AnsiOutput from '../RunCommand/AnsiOutput';

const styles = stylex.create({
  container: { overflow: 'hidden', paddingInlineStart: '8px', paddingInlineEnd: '0' },
  cwdLine: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextDescription,
    paddingInline: '8px',
  },
  diffContainer: { paddingInline: '8px' },
  truncatedNote: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextDescription,
    paddingInline: '4px',
  },
});

export interface DeviceCommandRenderProps extends BuiltinRenderProps<
  { command?: string; description?: string },
  RunCommandState
> {
  deviceCommand: DeviceCommand;
}

const isFailedRun = (pluginState?: RunCommandState | null): boolean => {
  if (!pluginState) return false;
  if (pluginState.success === false) return true;
  return typeof pluginState.exitCode === 'number' && pluginState.exitCode !== 0;
};

/**
 * Expanded tool card for `lh device exec|read|edit|write|cp|use`:
 * - `edit` renders a native unified `CodeDiff` matching Claude Code's Edit card.
 * - `read` syntax-highlights single-file text output with line gutters stripped.
 * - `exec` displays the clean remote command without `lh device exec <id> --`.
 */
const DeviceCommandRender = memo<DeviceCommandRenderProps>(
  ({ content, deviceCommand, pluginState }) => {
    const output = getRunCommandStdout(pluginState, content);
    const stderr = pluginState?.stderr?.trim() || '';
    const failed = isFailedRun(pluginState);

    const parsedDiff = useMemo(() => {
      if (deviceCommand.kind !== 'edit') return undefined;
      return parseDeviceEditDiff(
        output,
        failed
          ? undefined
          : {
              filePath: deviceCommand.path,
              newString: deviceCommand.newString,
              oldString: deviceCommand.oldString,
            },
      );
    }, [deviceCommand, failed, output]);

    const parsedRead = useMemo(() => {
      if (deviceCommand.kind !== 'read' || failed || deviceCommand.paths.length > 1)
        return undefined;
      return parseDeviceReadOutput(output);
    }, [deviceCommand, failed, output]);

    if (deviceCommand.kind === 'edit' && parsedDiff) {
      const filePath = parsedDiff.filePath || deviceCommand.path;
      const fileName = filePath ? path.basename(filePath) : '';
      const ext = filePath ? path.extname(filePath).slice(1).toLowerCase() : '';

      return (
        <Flexbox className={stylex.props(styles.diffContainer).className} gap={8}>
          <CodeDiff
            fileName={fileName || filePath}
            language={ext || undefined}
            newContent={parsedDiff.newContent}
            oldContent={parsedDiff.oldContent}
            showHeader={!!fileName}
            variant={'borderless'}
            viewMode={'unified'}
          />
          {stderr && <AnsiOutput text={stderr} />}
        </Flexbox>
      );
    }

    if (deviceCommand.kind === 'read' && parsedRead?.content) {
      const filePath = parsedRead.filePath || deviceCommand.paths[0] || '';
      const ext = filePath ? path.extname(filePath).slice(1).toLowerCase() : '';

      return (
        <Flexbox className={stylex.props(styles.container).className} gap={6}>
          <Highlighter
            wrap
            language={ext || 'text'}
            showLanguage={false}
            style={{ maxHeight: 240, overflow: 'auto' }}
            variant={'borderless'}
          >
            {parsedRead.content}
          </Highlighter>
          {parsedRead.truncatedNote && (
            <Text className={stylex.props(styles.truncatedNote).className}>
              {parsedRead.truncatedNote}
            </Text>
          )}
          {stderr && <AnsiOutput text={stderr} />}
        </Flexbox>
      );
    }

    if (deviceCommand.kind === 'write' && !failed && deviceCommand.content) {
      const ext = deviceCommand.path ? path.extname(deviceCommand.path).slice(1).toLowerCase() : '';

      return (
        <Flexbox className={stylex.props(styles.container).className} gap={8}>
          <Highlighter
            wrap
            language={ext || 'text'}
            showLanguage={false}
            style={{ maxHeight: 240, overflow: 'auto' }}
            variant={'borderless'}
          >
            {deviceCommand.content}
          </Highlighter>
          {stderr && <AnsiOutput text={stderr} />}
        </Flexbox>
      );
    }

    if (deviceCommand.kind === 'exec') {
      return (
        <Flexbox className={stylex.props(styles.container).className} gap={8}>
          <Block gap={8} padding={8} variant={'outlined'}>
            {deviceCommand.cwd && (
              <Text className={stylex.props(styles.cwdLine).className}>{deviceCommand.cwd}</Text>
            )}
            {deviceCommand.command && (
              <Highlighter
                wrap
                language={'sh'}
                showLanguage={false}
                style={{ maxHeight: 200, overflow: 'auto', paddingInline: 8 }}
                variant={'borderless'}
              >
                {deviceCommand.command}
              </Highlighter>
            )}
            {output && <AnsiOutput text={output} />}
            {stderr && <AnsiOutput text={stderr} />}
          </Block>
        </Flexbox>
      );
    }

    // Fallback for `cp`, `use`, multi-file `read`, or failed `edit`/`write`
    if (!output && !stderr) return null;

    return (
      <Flexbox className={stylex.props(styles.container).className} gap={8}>
        <Block gap={8} padding={8} variant={'outlined'}>
          {output && <AnsiOutput text={output} />}
          {stderr && <AnsiOutput text={stderr} />}
        </Block>
      </Flexbox>
    );
  },
);

DeviceCommandRender.displayName = 'DeviceCommandRender';

export default DeviceCommandRender;

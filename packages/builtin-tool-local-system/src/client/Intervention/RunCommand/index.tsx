import type { RunCommandParams } from '@lobechat/electron-client-ipc';
import type { BuiltinInterventionProps } from '@lobechat/types';
import { Flexbox, Highlighter, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { formatEnvLines } from './formatEnvLines';

const formatTimeout = (ms?: number) => {
  if (!ms) return null;

  const seconds = ms / 1000;

  // >= 60s show minutes
  if (seconds >= 60) {
    const minutes = seconds / 60;
    return `${minutes.toFixed(1)}min`;
  }

  // >= 1s show seconds
  if (seconds >= 1) {
    return `${seconds.toFixed(1)}s`;
  }

  // < 1s show milliseconds
  return `${ms}ms`;
};

const RunCommand = memo<BuiltinInterventionProps<RunCommandParams>>(({ args }) => {
  const { t } = useTranslation('tool');
  const { description, command, env, timeout } = args;
  const envLines = formatEnvLines(env);
  return (
    <Flexbox gap={8}>
      <Flexbox horizontal justify={'space-between'}>
        {description && <Text>{description}</Text>}
        {timeout && (
          <Text style={{ fontSize: 12 }} type={'secondary'}>
            timeout: {formatTimeout(timeout)}
          </Text>
        )}
      </Flexbox>
      {command && (
        <Highlighter
          wrap
          language={'sh'}
          showLanguage={false}
          style={{ padding: '4px 8px' }}
          variant={'outlined'}
        >
          {command}
        </Highlighter>
      )}
      {envLines && (
        <Flexbox gap={4}>
          <Text style={{ fontSize: 12 }} type={'secondary'}>
            {t('localFiles.runCommand.env')}
          </Text>
          <Highlighter
            wrap
            language={'sh'}
            showLanguage={false}
            style={{ padding: '4px 8px' }}
            variant={'outlined'}
          >
            {envLines}
          </Highlighter>
        </Flexbox>
      )}
    </Flexbox>
  );
});

export default RunCommand;

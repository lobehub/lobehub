import type { BuiltinInterventionProps } from '@lobechat/types';
import { Flexbox, Highlighter, Text } from '@lobehub/ui';
import { memo } from 'react';

interface ExecuteCodeParams {
  code: string;
  description?: string;
  language?: 'javascript' | 'python';
}

const LANGUAGE_NAMES: Record<string, string> = {
  javascript: 'JavaScript',
  python: 'Python',
};

/**
 * Approval card for `executeCode`: the code itself is the thing to approve, so
 * it is shown in full rather than summarized — this runs on the user's own
 * machine with the same reach as a shell command.
 */
const ExecuteCode = memo<BuiltinInterventionProps<ExecuteCodeParams>>(({ args }) => {
  const { code, description, language = 'python' } = args;

  return (
    <Flexbox gap={8}>
      <Flexbox horizontal justify={'space-between'}>
        {description && <Text>{description}</Text>}
        <Text style={{ fontSize: 12 }} type={'secondary'}>
          {LANGUAGE_NAMES[language] || language}
        </Text>
      </Flexbox>
      {code && (
        <Highlighter
          wrap
          language={language}
          showLanguage={false}
          style={{ padding: '4px 8px' }}
          variant={'outlined'}
        >
          {code}
        </Highlighter>
      )}
    </Flexbox>
  );
});

ExecuteCode.displayName = 'ExecuteCodeIntervention';

export default ExecuteCode;

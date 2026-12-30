import { isDesktop } from '@lobechat/const';
import { ActionIcon, type HighlighterProps } from '@lobehub/ui';
import { PlayIcon } from 'lucide-react';
import { lazy, Suspense, use, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { messageStateSelectors, useConversationStore } from '@/features/Conversation/store';

import { TerminalAvailableContext } from './TerminalAvailableContext';

const RunDialog = lazy(() => import('./RunDialog'));

const ShellAction = ({
  id,
  language,
  content,
}: {
  id: string;
  language: string;
  content: string;
}) => {
  const available = use(TerminalAvailableContext);
  const generating = useConversationStore(messageStateSelectors.isAssistantGroupItemGenerating(id));
  const { t } = useTranslation('chat');
  const [script, setScript] = useState<string>();
  if (!available || generating || !content.trim()) return null;
  const title = t(isDesktop ? 'terminalPanel.script.local' : 'terminalPanel.script.remote');
  return (
    <>
      <ActionIcon
        aria-label={title}
        icon={PlayIcon}
        size="small"
        title={title}
        onClick={() => setScript(content)}
      />
      {script && (
        <Suspense>
          <RunDialog language={language} script={script} onClose={() => setScript(undefined)} />
        </Suspense>
      )}
    </>
  );
};

export const shellActions =
  (id: string): NonNullable<HighlighterProps['actionsRender']> =>
  ({ content, language, originalNode }) => {
    if (!/^(bash|sh|shell|zsh)$/i.test(language)) return originalNode;
    return (
      <>
        <ShellAction content={content} id={id} language={language.toLowerCase()} />
        {originalNode}
      </>
    );
  };

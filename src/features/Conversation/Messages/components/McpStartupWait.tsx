import { Button, Flexbox } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { aiAgentService } from '@/services/aiAgent';
import { type McpStartupMetadata } from '@/store/chat/slices/operation/types';
import { elapsedTimeStyles, shinyTextStyles } from '@/styles/loading';

interface McpStartupWaitProps {
  elapsedSeconds?: number;
  wait: McpStartupMetadata;
}

/**
 * A device run holds Claude Code's first message until its MCP servers
 * connect. Names the servers it still waits for, and lets the user send the
 * message now; servers that connect later still join the session.
 */
const McpStartupWait = ({ elapsedSeconds, wait }: McpStartupWaitProps) => {
  const { t } = useTranslation('chat');
  const [skipping, setSkipping] = useState(false);
  const { serverOperationId } = wait;

  const skip = async () => {
    if (!serverOperationId) return;
    setSkipping(true);
    try {
      const result = await aiAgentService.skipHeteroMcpStartup({
        operationId: serverOperationId,
      });
      // Accepted: the next progress report clears this row.
      if (result.status !== 'accepted') setSkipping(false);
    } catch {
      setSkipping(false);
    }
  };

  return (
    <Flexbox horizontal align={'center'} gap={8}>
      <span className={shinyTextStyles.shinyText}>
        {wait.pending.length > 0
          ? t('operation.mcpStartup', { names: wait.pending.join(', ') })
          : t('operation.mcpStartup.discovering')}
        ...
      </span>
      {elapsedSeconds !== undefined && (
        <span className={elapsedTimeStyles.elapsedTime}>({elapsedSeconds}s)</span>
      )}
      {serverOperationId && (
        <Button loading={skipping} size={'small'} type={'text'} onClick={skip}>
          {t('operation.mcpStartup.skip')}
        </Button>
      )}
    </Flexbox>
  );
};

export default McpStartupWait;

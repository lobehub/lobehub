import { Checkbox, Flexbox, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type SyncHistoryResult,
  syncHistoryToAgent,
} from '@/features/HeteroSessionImport/syncAgentHistory';

const SYNC_SOURCES = new Set<string>(['claude-code', 'codex']);

/** Only Claude Code / Codex transcripts are understood by the importer. */
export const supportsHistorySync = (type: string) => SYNC_SOURCES.has(type);

/** Sync the freshly connected agents' earlier local sessions; a failure never undoes the connection. */
export const syncCreatedAgentsHistory = async <
  T extends { agentId: string; provider: { type: string }; sync?: SyncHistoryResult },
>(
  created: T[],
  refreshTopics: () => Promise<unknown>,
) => {
  await Promise.all(
    created.map(async (agent) => {
      if (!supportsHistorySync(agent.provider.type)) return;
      try {
        agent.sync = await syncHistoryToAgent({
          agentId: agent.agentId,
          source: agent.provider.type as 'claude-code' | 'codex',
        });
      } catch (error) {
        console.error('[ConnectAgent] history sync failed', error);
        agent.sync = { failed: 1, messages: 0, sessions: 0, skipped: 0 };
      }
    }),
  );
  // the agents already exist: a failed refresh must not turn that into a create error
  await refreshTopics().catch((error) =>
    console.error('[ConnectAgent] topic refresh failed', error),
  );
};

export const SyncHistoryCheckbox = memo<{
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}>(({ checked, disabled, onChange }) => {
  const { t } = useTranslation('chat');
  return (
    <Checkbox checked={checked} disabled={disabled} onChange={onChange}>
      <Flexbox gap={1}>
        <Text fontSize={13}>{t('connectAgent.create.syncHistory')}</Text>
        <Text fontSize={12} type={'secondary'}>
          {t('connectAgent.create.syncHistoryHint')}
        </Text>
      </Flexbox>
    </Checkbox>
  );
});

export const SyncHistoryResultText = memo<{ result: SyncHistoryResult }>(({ result }) => {
  const { t } = useTranslation('chat');
  const empty = result.sessions + result.skipped + result.failed === 0;
  return (
    <Text fontSize={12} type={result.failed > 0 ? 'warning' : 'success'}>
      {empty
        ? t('connectAgent.create.syncHistoryNone')
        : t('connectAgent.create.syncHistoryResult', {
            messages: result.messages.toLocaleString(),
            sessions: result.sessions,
          }) +
          (result.failed > 0
            ? t('connectAgent.create.syncHistoryFailed', { count: result.failed })
            : '')}
    </Text>
  );
});

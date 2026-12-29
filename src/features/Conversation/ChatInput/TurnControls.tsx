'use client';

import { Button, Flexbox, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { nanoid } from 'nanoid';
import { memo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import ModelSwitchPanel from '@/features/ModelSwitchPanel';
import { useChatStore } from '@/store/chat';

import { turnForTopic } from './turnRun';

const noSubscription = () => () => {};
const noSnapshot = () => undefined;

/** Shows the model of the turn that runs, and lets its user go on with another one. */
const TurnControls = memo<{ topicId?: string | null; threadId?: string | null }>(
  ({ topicId, threadId }) => {
    const { t } = useTranslation(['chat', 'common']);
    const turn = useChatStore((state) => turnForTopic(state, topicId, threadId));
    const view = useSyncExternalStore(
      turn?.subscribe ?? noSubscription,
      turn?.getSnapshot ?? noSnapshot,
      noSnapshot,
    );
    const [busy, setBusy] = useState(false);
    if (!turn || view?.scope !== 'owner' || !view.model || !view.provider) return null;

    const switchModel = async (target: { model: string; provider: string }) => {
      if (busy) return;
      setBusy(true);
      try {
        await turn.client.command(view.turnId, {
          commandId: nanoid(),
          kind: 'switch',
          ...target,
        });
        toast.success(t('turn.command.accepted'));
      } catch {
        toast.error(t('operationFailed', { ns: 'common' }));
      } finally {
        turn.refresh();
        setBusy(false);
      }
    };
    return (
      <Flexbox
        horizontal
        paddingBlock={6}
        paddingInline={12}
        style={{
          background: cssVar.colorBgContainer,
          border: `1px solid ${cssVar.colorBorderSecondary}`,
          borderRadius: 12,
        }}
      >
        <ModelSwitchPanel
          model={view.model}
          openOnHover={false}
          provider={view.provider}
          onModelChange={({ model, provider }) => switchModel({ model, provider })}
        >
          <Button
            aria-label={t('turn.command.switch')}
            disabled={busy}
            size={'small'}
            type={'text'}
          >
            {view.model}
          </Button>
        </ModelSwitchPanel>
      </Flexbox>
    );
  },
);
TurnControls.displayName = 'TurnControls';
export default TurnControls;

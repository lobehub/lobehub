'use client';

import type { LoopContext } from '@lobechat/types';
import { Button, Flexbox, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { nanoid } from 'nanoid';
import { memo, use, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { LoopContextTrigger } from '@/features/ChatInput/ActionBar/Token/loopContextTrigger';
import ModelSwitchPanel from '@/features/ModelSwitchPanel';
import { useChatStore } from '@/store/chat';

import LoopApproval, { ActionName } from './LoopApproval';
import { loopForTopic, requiresAction, useLiveActions, useWorkingToolRefresh } from './loopRun';

const noSubscription = () => () => {};
const noSnapshot = () => undefined;

const Budget = memo<{ context: LoopContext }>(({ context }) => {
  const { t } = useTranslation('chat');
  const label = t(context.estimated ? 'loop.context.estimate' : 'loop.context.measured');
  const open = use(LoopContextTrigger);
  return (
    <Button aria-label={label} disabled={!open} size={'small'} type={'text'} onClick={open}>
      {context.estimated ? '≈ ' : ''}
      {context.input.toLocaleString()} /{' '}
      {!context.window || context.unknown?.includes('window')
        ? t('loop.context.unknown')
        : context.window.toLocaleString()}
    </Button>
  );
});
Budget.displayName = 'LoopBudget';

const LoopControls = memo<{ topicId?: string | null; threadId?: string | null }>(
  ({ topicId, threadId }) => {
    const { t } = useTranslation(['chat', 'common']);
    const loop = useChatStore((state) => loopForTopic(state, topicId, threadId));
    const view = useSyncExternalStore(
      loop?.subscribe ?? noSubscription,
      loop?.getSnapshot ?? noSnapshot,
      noSnapshot,
    );
    const [busy, setBusy] = useState(false);
    const actions = useLiveActions(view?.scope === 'owner' ? view.pendingActions : undefined);
    useWorkingToolRefresh(actions, loop?.refresh);
    if (!loop || !view) return null;
    const owner = view.scope === 'owner';
    const context = owner ? view.context : undefined;
    if (!context && !actions.length && !view.pendingCount && !view.lastCommand) return null;

    const submit = async (request: () => Promise<unknown>) => {
      if (busy) return;
      setBusy(true);
      try {
        await request();
        toast.success(t('loop.command.accepted'));
      } catch {
        toast.error(t('operationFailed', { ns: 'common' }));
      } finally {
        loop.refresh();
        setBusy(false);
      }
    };
    return (
      <Flexbox
        gap={6}
        paddingBlock={6}
        paddingInline={12}
        style={{
          background: cssVar.colorBgContainer,
          border: `1px solid ${cssVar.colorBorderSecondary}`,
          borderRadius: 12,
          maxHeight: '34vh',
          overflowY: 'auto',
        }}
      >
        {context && (
          <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
            {owner && !view.heteroType ? (
              <ModelSwitchPanel
                model={context.model}
                openOnHover={false}
                provider={context.provider}
                onModelChange={({ model, provider }) =>
                  submit(() =>
                    loop.client.command(view.turnId, {
                      commandId: nanoid(),
                      generation: view.generation,
                      kind: 'switch',
                      model,
                      provider,
                    }),
                  )
                }
              >
                <Button
                  aria-label={t('loop.command.switch')}
                  disabled={busy}
                  size={'small'}
                  type={'text'}
                >
                  {context.model}
                </Button>
              </ModelSwitchPanel>
            ) : (
              <Text>{context.model}</Text>
            )}
            <Budget context={context} />
          </Flexbox>
        )}
        {!!view.pendingCount ? (
          <Text type={'secondary'}>{t('loop.command.pending', { count: view.pendingCount })}</Text>
        ) : view.lastCommand ? (
          <Text type={'secondary'}>{t('loop.command.applied', { seq: view.lastCommand.seq })}</Text>
        ) : null}
        {actions.map((action) =>
          requiresAction(action) ? (
            <LoopApproval
              action={action}
              client={loop.client}
              key={action.actionId + '/' + action.version}
              onSettled={loop.refresh}
            />
          ) : (
            <Flexbox gap={4} key={action.actionId}>
              <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
                <ActionName action={action} />
                <Text type={'secondary'}>
                  {view.progress?.get(action.actionId) ?? t('loop.action.inProgress')}
                </Text>
              </Flexbox>
              {action.executor === 'browser' &&
              loop.executeHere &&
              loop.browserAction?.(action.actionId) ? (
                <Button
                  disabled={busy}
                  size={'small'}
                  onClick={() => submit(() => loop.executeHere!(action.actionId))}
                >
                  {t(
                    loop.browserAction(action.actionId) === 'execute'
                      ? 'loop.action.execute'
                      : 'loop.action.retryReceipt',
                  )}
                </Button>
              ) : null}
            </Flexbox>
          ),
        )}
      </Flexbox>
    );
  },
);
LoopControls.displayName = 'LoopControls';
export default LoopControls;

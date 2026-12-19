'use client';

import type { LoopAction, LoopContext } from '@lobechat/types';
import { Button, Flexbox, Popover, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { nanoid } from 'nanoid';
import { memo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import ModelSwitchPanel from '@/features/ModelSwitchPanel';
import { useChatStore } from '@/store/chat';

import { loopForTopic } from './loopRun';

const noSubscription = () => () => {};
const noSnapshot = () => undefined;

const Budget = memo<{ context: LoopContext }>(({ context }) => {
  const { t } = useTranslation('chat');
  const label = t(context.estimated ? 'loop.context.estimate' : 'loop.context.measured');
  return (
    <Popover
      content={
        <Flexbox gap={4}>
          <Text weight={500}>{label}</Text>
          <Text>
            {t('loop.context.budget', {
              input: context.input,
              reserved: context.reserved,
              remaining: context.remaining,
            })}
          </Text>
          {context.sections.map((item) => (
            <Flexbox horizontal gap={12} justify={'space-between'} key={item.id}>
              <Text type={'secondary'}>{item.label}</Text>
              <Text>
                {item.estimated ? '≈ ' : ''}
                {item.tokens.toLocaleString()}
              </Text>
            </Flexbox>
          ))}
        </Flexbox>
      }
    >
      <Button aria-label={label} size={'small'} type={'text'}>
        {context.estimated ? '≈ ' : ''}
        {context.input.toLocaleString()} / {context.window.toLocaleString()}
      </Button>
    </Popover>
  );
});
Budget.displayName = 'LoopBudget';

const LoopControls = memo<{ topicId?: string | null }>(({ topicId }) => {
  const { t } = useTranslation(['chat', 'common']);
  const loop = useChatStore((state) => loopForTopic(state, topicId));
  const view = useSyncExternalStore(
    loop?.subscribe ?? noSubscription,
    loop?.getSnapshot ?? noSnapshot,
    noSnapshot,
  );
  const [busy, setBusy] = useState(false);
  if (!loop || !view) return null;
  const owner = view.scope === 'owner';
  const { context } = view;
  const actions = owner
    ? view.pendingActions.filter((a) => ['pending', 'approved', 'claimed'].includes(a.status))
    : [];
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
  const decide = (action: LoopAction, decision: 'approve' | 'reject') =>
    submit(() =>
      loop.client.decide(action.actionId, {
        commandId: nanoid(),
        decision,
        version: action.version,
      }),
    );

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
          {owner ? (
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
      {actions.map((action) => (
        <Flexbox gap={4} key={action.actionId}>
          <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
            <Text weight={500}>{action.name}</Text>
            <Text type={'secondary'}>{action.target}</Text>
            <Text type={'secondary'}>
              {view.progress?.get(action.actionId) ??
                (action.status === 'pending' ? t('loop.action.pending') : '')}
            </Text>
          </Flexbox>
          {action.status === 'pending' ? (
            <>
              <pre style={{ margin: 0, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
                {action.arguments}
              </pre>
              <Flexbox horizontal gap={8}>
                <Button
                  disabled={busy}
                  size={'small'}
                  type={'primary'}
                  onClick={() => decide(action, 'approve')}
                >
                  {t('loop.action.approve')}
                </Button>
                <Button disabled={busy} size={'small'} onClick={() => decide(action, 'reject')}>
                  {t('loop.action.reject')}
                </Button>
              </Flexbox>
            </>
          ) : action.executor === 'browser' && loop.executeHere ? (
            <Button
              disabled={busy}
              size={'small'}
              onClick={() => submit(() => loop.executeHere!(action.actionId))}
            >
              {t(action.status === 'approved' ? 'loop.action.execute' : 'loop.action.retryReceipt')}
            </Button>
          ) : null}
        </Flexbox>
      ))}
    </Flexbox>
  );
});
LoopControls.displayName = 'LoopControls';
export default LoopControls;

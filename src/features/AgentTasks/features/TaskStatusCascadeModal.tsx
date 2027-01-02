'use client';

import type { TaskStatus } from '@lobechat/types';
import {
  Button,
  createModal,
  cssVar,
  Flexbox,
  Icon,
  ScrollArea,
  Text,
  useModalContext,
} from '@lobehub/ui';
import { cssVar as sxVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { densityTokens } from '@/styles/density.stylex';

import { getTaskStatusMeta, isScheduledTask } from './taskStatusMeta';

const styles = stylex.create({
  actions: {
    padding: densityTokens['--lobe-density-card-padding'],
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: sxVar.colorBorderSecondary,
  },
  content: {
    paddingBlockStart: '20px',
    paddingBlockEnd: '16px',
    paddingInline: '20px',
  },
  list: {
    maxHeight: '280px',
    marginBlockStart: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: sxVar.colorBorderSecondary,
    borderRadius: sxVar.borderRadius,
  },
  row: {
    paddingBlock: '6px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderBlockEndWidth: { 'default': null, ':not(:last-child)': '1px' },
    borderBlockEndStyle: { 'default': null, ':not(:last-child)': 'solid' },
    borderBlockEndColor: { 'default': null, ':not(:last-child)': sxVar.colorBorderSecondary },
  },
});

interface TaskStatusCascadeModalContentProps {
  onApply: (includeSubtasks: boolean) => Promise<void>;
  onCancel: () => void;
  subtasks: TaskStatusCascadeItem[];
  targetStatus: TaskStatus;
}

export interface TaskStatusCascadeItem {
  automationMode?: string | null;
  identifier: string;
  name?: string | null;
  status?: string;
}

/**
 * Apply-and-close flow shared by the modal buttons: on failure the modal stays
 * open with an inline error so the user can retry or cancel explicitly, instead
 * of the rejection being silently discarded.
 */
export const useCascadeApply = (onApply: (includeSubtasks: boolean) => Promise<void>) => {
  const { t } = useTranslation('chat');
  const { close } = useModalContext();
  const [loadingAction, setLoadingAction] = useState<'all' | 'parent' | null>(null);
  const [error, setError] = useState<InlineErrorState | null>(null);

  const handleApply = async (includeSubtasks: boolean) => {
    setLoadingAction(includeSubtasks ? 'all' : 'parent');
    setError(null);
    try {
      await onApply(includeSubtasks);
      close();
    } catch (error) {
      console.error('[TaskStatusCascadeModal] Failed to apply status change:', error);
      setError(toInlineError(t('taskDetail.statusCascade.applyFailedRetry'), error));
    } finally {
      setLoadingAction(null);
    }
  };

  return { error, handleApply, loadingAction };
};

const TaskStatusCascadeModalContent = ({
  onApply,
  onCancel,
  subtasks,
  targetStatus,
}: TaskStatusCascadeModalContentProps) => {
  const { t } = useTranslation('chat');
  const { close, setCanDismissByClickOutside } = useModalContext();
  const { error, handleApply, loadingAction } = useCascadeApply(onApply);

  useEffect(() => {
    setCanDismissByClickOutside(!loadingAction);
  }, [loadingAction, setCanDismissByClickOutside]);

  useEffect(() => {
    if (!loadingAction) return;
    const preventEscapeDismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', preventEscapeDismiss, true);
    return () => window.removeEventListener('keydown', preventEscapeDismiss, true);
  }, [loadingAction]);

  const handleCancel = () => {
    onCancel();
    close();
  };

  return (
    <Flexbox>
      <Flexbox className={stylex.props(styles.content).className} gap={8}>
        <Text as={'h3'} weight={'bold'}>
          {t('taskDetail.statusCascade.title')}
        </Text>
        <Text color={cssVar.colorTextSecondary}>
          {t('taskDetail.statusCascade.description', {
            count: subtasks.length,
            status: t(`taskDetail.status.${targetStatus}`),
          })}
        </Text>
        <ScrollArea className={stylex.props(styles.list).className}>
          {subtasks.map((task) => {
            const status = task.status as TaskStatus | undefined;
            const meta = getTaskStatusMeta(status ?? 'backlog', isScheduledTask(task));

            return (
              <Flexbox
                horizontal
                align={'center'}
                className={stylex.props(styles.row).className}
                gap={10}
                key={task.identifier}
              >
                <Icon color={meta.color} icon={meta.icon} />
                <Flexbox flex={1}>
                  <Text ellipsis>{task.name || task.identifier}</Text>
                </Flexbox>
                <Text color={cssVar.colorTextTertiary}>
                  {t(`taskDetail.${meta.labelKey}` as never, { defaultValue: meta.label })}
                </Text>
              </Flexbox>
            );
          })}
        </ScrollArea>
        {error && <InlineErrorText detail={error.detail}>{error.summary}</InlineErrorText>}
      </Flexbox>
      <Flexbox
        horizontal
        className={stylex.props(styles.actions).className}
        gap={8}
        justify={'space-between'}
      >
        <Button disabled={!!loadingAction} onClick={handleCancel}>
          {t('taskDetail.statusCascade.cancel')}
        </Button>
        <Flexbox horizontal gap={8}>
          <Button
            disabled={!!loadingAction}
            loading={loadingAction === 'parent'}
            onClick={() => void handleApply(false)}
          >
            {t('taskDetail.statusCascade.parentOnly')}
          </Button>
          <Button
            disabled={!!loadingAction}
            loading={loadingAction === 'all'}
            variant={'primary'}
            onClick={() => void handleApply(true)}
          >
            {t('taskDetail.statusCascade.updateAll')}
          </Button>
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
};

interface CreateTaskStatusCascadeModalOptions {
  onApply: (includeSubtasks: boolean) => Promise<void>;
  subtasks: TaskStatusCascadeItem[];
  targetStatus: TaskStatus;
}

export const createTaskStatusCascadeModal = ({
  onApply,
  subtasks,
  targetStatus,
}: CreateTaskStatusCascadeModalOptions): Promise<boolean> =>
  new Promise((resolve) => {
    let applied = false;
    createModal({
      content: (
        <TaskStatusCascadeModalContent
          subtasks={subtasks}
          targetStatus={targetStatus}
          onCancel={() => resolve(false)}
          onApply={async (includeSubtasks) => {
            await onApply(includeSubtasks);
            applied = true;
            resolve(true);
          }}
        />
      ),
      maskClosable: true,
      footer: null,
      onOpenChangeComplete: (open) => {
        if (!open && !applied) resolve(false);
      },
      styles: { content: { padding: 0 } },
      title: false,
      width: 'min(92vw, 620px)',
    });
  });

'use client';

import type { BuiltinInterventionProps } from '@lobechat/types';
import { Button, Center, Flexbox, Skeleton, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import { memo, useLayoutEffect } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import LibIcon from '@/components/LibIcon';
import { useClientDataSWR } from '@/libs/swr';
import { knowledgeBaseService } from '@/services/knowledgeBase';

import type { DeleteKnowledgeBaseArgs } from '../../../types';

/** SWR key of the library an approval card is about; the workspace is added by the hook. */
const DELETE_TARGET_SWR_KEY = 'builtin-knowledge-base-delete-target';

const styles = stylex.create({
  body: {
    minInlineSize: 0,
  },
  // Only the part that cannot be taken back is red.
  danger: {
    color: cssVar.colorError,
  },
  icon: {
    flex: 'none',
    inlineSize: '40px',
    blockSize: '40px',
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorFillTertiary,
  },
  // A library name is free text: wrap it, so the whole name is read before approving.
  title: {
    overflowWrap: 'anywhere',
  },
});

const Card = ({ children }: { children: ReactNode }) => (
  <Flexbox horizontal gap={12} paddingBlock={8}>
    <Center {...stylex.props(styles.icon)}>
      <LibIcon />
    </Center>
    <Flexbox flex={1} gap={4} {...stylex.props(styles.body)}>
      {children}
    </Flexbox>
  </Flexbox>
);

/**
 * Approval for deleting a library. The call carries only an id, so the card
 * names the library as the server has it, and holds approval until it can.
 */
const DeleteKnowledgeBase = memo<BuiltinInterventionProps<DeleteKnowledgeBaseArgs>>(
  ({ args, onApprovalBlockedChange }) => {
    const { t } = useTranslation('plugin');
    const { t: tCommon } = useTranslation('common');
    const id = args?.id;
    const {
      data: target,
      error,
      isLoading,
      mutate,
    } = useClientDataSWR(
      id ? [DELETE_TARGET_SWR_KEY, id] : null,
      () => knowledgeBaseService.getKnowledgeBaseById(id),
      { revalidateOnFocus: false },
    );

    const blocked = !target;
    useLayoutEffect(() => {
      onApprovalBlockedChange?.(blocked);
    }, [blocked, onApprovalBlockedChange]);

    if (!target && isLoading)
      return (
        <Card>
          <Skeleton.Text rows={2} />
        </Card>
      );

    if (!target)
      return (
        <Card>
          <Text weight={500}>
            {t('builtins.builtin-knowledge-base.deleteKnowledgeBase.unavailable')}
          </Text>
          <Text fontSize={13} type={'secondary'}>
            {t('builtins.builtin-knowledge-base.deleteKnowledgeBase.unavailableDesc')}
          </Text>
          {error && (
            <Flexbox horizontal paddingBlock={4}>
              <Button size={'small'} onClick={() => mutate()}>
                {tCommon('retry')}
              </Button>
            </Flexbox>
          )}
        </Card>
      );

    return (
      <Card>
        <Text weight={500} {...stylex.props(styles.title)}>
          {t('builtins.builtin-knowledge-base.deleteKnowledgeBase.title', { name: target.name })}
        </Text>
        <Text fontSize={13} type={'secondary'}>
          <Trans
            components={{ danger: <span {...stylex.props(styles.danger)} /> }}
            i18nKey={'builtins.builtin-knowledge-base.deleteKnowledgeBase.desc'}
            ns={'plugin'}
          />
        </Text>
      </Card>
    );
  },
);

DeleteKnowledgeBase.displayName = 'DeleteKnowledgeBaseIntervention';

export default DeleteKnowledgeBase;

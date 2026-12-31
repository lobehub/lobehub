import { type ArtboardFinalizeIssue, checkFinalizeReadiness } from '@lobechat/types';
import { Button, Flexbox, Icon, ScrollArea, Tag, Text, toast, useModalContext } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type TFunction } from 'i18next';
import { LockIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAcceptanceOrigin } from '@/features/Acceptance/origin';

import { useBoardNotice } from '../Board/useBoardNotice';
import { useSubmitBatch } from '../Board/useSubmitBatch';
import { announceFinalized } from '../data/announceFinalized';
import { finalizeBoard } from '../data/finalizeBoard';
import { summarizeRounds } from '../data/submitBatch';
import { useBoardModel } from '../data/useBoardModel';
import type { BoardModel } from '../model';
import PendingItem from './PendingItem';

const BODY_MAX_HEIGHT = 'min(60vh, 520px)';

const styles = stylex.create({
  body: {
    paddingBlockStart: '4px',
    paddingBlockEnd: '16px',
    paddingInline: 16,
  },
  footer: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    paddingBlock: 12,
    paddingInline: 16,
  },
  check: {
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: 1,
    paddingBlock: 8,
  },
  lock: {
    backgroundColor: cssVar.colorFillQuaternary,
    borderRadius: cssVar.borderRadiusLG,
    color: cssVar.colorTextSecondary,
    fontSize: 13,
    padding: 12,
  },
});

type StructureIssue = Exclude<
  ArtboardFinalizeIssue,
  { code: 'missing_check' | 'open_question' | 'open_round' }
>;

const isStructureIssue = (issue: ArtboardFinalizeIssue): issue is StructureIssue =>
  issue.code !== 'missing_check' && issue.code !== 'open_question' && issue.code !== 'open_round';

const issueText = (board: BoardModel, t: TFunction<'project'>, issue: StructureIssue) =>
  issue.code === 'unreachable'
    ? t('artboard.finalize.issue.unreachable', {
        title: board.boardById[issue.boardId]?.title ?? issue.boardId,
      })
    : t(`artboard.finalize.issue.${issue.code}`);

const FinalizeBody = ({ board }: { board: BoardModel }) => {
  const { t } = useTranslation('project');
  const { close } = useModalContext();
  const origin = useAcceptanceOrigin();
  const submitBatch = useSubmitBatch(board);
  const report = useBoardNotice(board.artboard);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const rounds = summarizeRounds(board.openRounds);
  const canSubmit = rounds.total > 0 && rounds.undecided === 0;

  const submit = async () => {
    setSubmitting(true);
    try {
      await submitBatch(board.openRounds.map((round) => round.id));
      close();
    } finally {
      setSubmitting(false);
    }
  };

  const issues = checkFinalizeReadiness(board.artboard.content);
  const structureIssues = issues.filter(isStructureIssue);
  const checks = board.journeyBoards.filter((item) => item.type !== 'decision');
  const { artboard } = board;
  const artboardId = artboard.id;

  const confirm = async () => {
    setSaving(true);
    try {
      const result = await finalizeBoard({
        announce: async (acceptanceId) => {
          const { outgoing, status } = await announceFinalized({
            acceptanceUrl: `${origin}/acceptance/${acceptanceId}`,
            artboard,
            count: checks.length,
          });
          report(status, outgoing, t('artboard.finalize.notifyFailed'));
        },
        artboardId,
        revision: artboard.revision,
      });
      close();
      const url = result.acceptanceId ? `${origin}/acceptance/${result.acceptanceId}` : undefined;
      toast.success({
        actions: url
          ? [
              {
                label: t('artboard.finalize.openAcceptance'),
                onClick: () => window.open(url, '_blank', 'noopener'),
              },
            ]
          : undefined,
        title: t('artboard.finalize.success', { count: checks.length }),
      });
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <ScrollArea
        disableContentFit
        scrollFade
        style={{ maxHeight: BODY_MAX_HEIGHT, overflow: 'hidden' }}
        viewportProps={{ style: { height: 'auto', maxHeight: BODY_MAX_HEIGHT } }}
      >
        <Flexbox gap={16} {...stylex.props(styles.body)}>
          {structureIssues.length > 0 && (
            <Flexbox gap={4}>
              {structureIssues.map((issue) => (
                <Text
                  key={issue.code === 'unreachable' ? `${issue.code}:${issue.boardId}` : issue.code}
                  type="warning"
                >
                  {issueText(board, t, issue)}
                </Text>
              ))}
            </Flexbox>
          )}
          {board.blockers.length > 0 && (
            <Flexbox gap={8}>
              <Text strong>
                {t('artboard.finalize.pendingTitle', { count: board.blockers.length })}
              </Text>
              {board.blockers.map((blocker) => (
                <PendingItem blocker={blocker} key={blocker.id} onDiscuss={close} />
              ))}
              {canSubmit && (
                <Flexbox horizontal justify="flex-end">
                  <Button loading={submitting} variant={'primary'} onClick={submit}>
                    {t('artboard.submit.action')}
                  </Button>
                </Flexbox>
              )}
            </Flexbox>
          )}
          {checks.length > 0 && (
            <Flexbox gap={4}>
              <Text strong>{t('artboard.finalize.checksTitle', { count: checks.length })}</Text>
              {checks.map((item) => (
                <Flexbox
                  horizontal
                  align="center"
                  gap={8}
                  key={item.id}
                  {...stylex.props(styles.check)}
                >
                  <Text
                    style={{ flex: 1, minWidth: 0 }}
                    type={item.expected ? undefined : 'warning'}
                  >
                    {item.expected || t('artboard.finalize.missingCheck')}
                  </Text>
                  <Tag size={'small'}>{item.title}</Tag>
                </Flexbox>
              ))}
            </Flexbox>
          )}
        </Flexbox>
      </ScrollArea>
      <Flexbox gap={12} {...stylex.props(styles.footer)}>
        <Flexbox horizontal align="flex-start" gap={8} {...stylex.props(styles.lock)}>
          <Icon icon={LockIcon} style={{ marginTop: 3 }} />
          <span>{t('artboard.finalize.lockNote')}</span>
        </Flexbox>
        <Flexbox horizontal gap={8} justify="flex-end">
          <Button onClick={close}>{t('artboard.finalize.cancel')}</Button>
          <Button
            disabled={issues.length > 0}
            loading={saving}
            variant={'primary'}
            onClick={confirm}
          >
            {issues.length
              ? t('artboard.finalize.blocked', { count: issues.length })
              : t('artboard.finalize.confirm')}
          </Button>
        </Flexbox>
      </Flexbox>
    </>
  );
};

const FinalizeContent = ({ artboardId }: { artboardId: string }) => {
  const board = useBoardModel(artboardId);
  return board ? <FinalizeBody board={board} /> : null;
};

export default FinalizeContent;

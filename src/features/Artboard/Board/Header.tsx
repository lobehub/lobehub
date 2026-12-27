import { ActionIcon, Button, Flexbox, Segmented } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ClipboardCheckIcon, ListTreeIcon, LockIcon, StampIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { sidebarRow } from '@/styles/density.stylex';

import { useBoard } from '../BoardContext';
import { nextQuestion, waitingQuestions } from '../data/commentModel';
import { useArtboardComments } from '../data/useArtboardComments';
import { createFinalizeModal } from '../Finalize';
import OpenConversation from '../Gallery/OpenConversation';
import { artboardActions, useArtboardStore } from '../store';
import type { BoardMode, VerifyView } from '../types';
import { floatStyles } from '../Viewport/floatStyles';
import HeaderBar, { headerNodrag, useHeaderToolSize } from './HeaderBar';
import { headerChrome } from './headerChrome';
import PageMenu from './PageMenu';
import ShareButton from './ShareButton';

const styles = stylex.create({
  chip: {
    alignItems: 'center',
    borderRadius: sidebarRow.radius,
    display: 'flex',
    flex: 'none',
    fontWeight: 500,
    gap: 6,
    height: 26,
    paddingInline: 8,
    whiteSpace: 'nowrap',
  },
  questions: {
    backgroundColor: {
      ':hover': cssVar.colorWarningBgHover,
      'default': cssVar.colorWarningBg,
    },
    borderWidth: 0,
    color: cssVar.colorWarningText,
    fontSize: sidebarRow.textFontSize,
  },
  finalized: {
    backgroundColor: cssVar.colorSuccessBg,
    color: cssVar.colorSuccessText,
  },
  finalize: {
    borderRadius: sidebarRow.radius,
    fontWeight: 500,
    height: sidebarRow.controlHeight,
    paddingInline: 12,
  },
});

interface HeaderProps {
  narrow: boolean;
  /** The board is in the Works modal; the header closes it. */
  onClose?: () => void;
  /** The board covers the whole window; the header returns it to the side panel. */
  onExitFullscreen?: () => void;
}

const Header = ({ narrow, onClose, onExitFullscreen }: HeaderProps) => {
  const { t } = useTranslation('project');
  const toolSize = useHeaderToolSize();
  const board = useBoard();
  const { finalized } = board;
  const nodrag = headerNodrag(headerChrome({ onClose, onExitFullscreen }));
  const pendingLeft = board.blockers.length;
  const { data: threads = [] } = useArtboardComments(board.artboard.id);
  const waiting = waitingQuestions(threads).length;
  const { gallery, mode, outlineOpen, verifyOpen, verifyView } = useArtboardStore((s) => ({
    gallery: s.gallery,
    mode: s.mode,
    outlineOpen: s.outlineOpen,
    verifyOpen: s.verifyOpen,
    verifyView: s.verifyView,
  }));
  const divider = <span {...stylex.props(floatStyles.divider)} />;

  const showNextQuestion = () => {
    const next = nextQuestion(threads, useArtboardStore.getState().openThreadId);
    if (next) artboardActions.showThread(next);
  };

  const identity = (
    <Flexbox horizontal align={'center'} gap={2} style={{ minWidth: 0 }}>
      <ActionIcon
        active={outlineOpen}
        aria-expanded={outlineOpen}
        className={nodrag}
        disabled={mode === 'verify'}
        icon={ListTreeIcon}
        size={toolSize}
        title={t('artboard.header.outline')}
        onClick={() => artboardActions.setOutlineOpen(!outlineOpen)}
      />
      {!narrow && divider}
      <PageMenu className={nodrag} />
    </Flexbox>
  );
  const review = (
    <Flexbox horizontal align={'center'} className={nodrag} gap={2}>
      {mode === 'verify' && (
        <Segmented
          size={'small'}
          value={verifyView}
          options={[
            { label: t('artboard.verifyBar.board'), value: 'board' },
            { label: t('artboard.verifyBar.list'), value: 'list' },
          ]}
          onChange={(value) => artboardActions.setVerifyView(value as VerifyView)}
        />
      )}
      {waiting > 0 && (
        <>
          {divider}
          <Button {...stylex.props(styles.chip, styles.questions)} onClick={showNextQuestion}>
            {t('artboard.header.questions', { count: waiting })}
          </Button>
        </>
      )}
    </Flexbox>
  );
  const stage = (
    <Flexbox horizontal align={'center'} className={nodrag} gap={8}>
      <Segmented
        size={'small'}
        value={mode}
        options={[
          { label: t('artboard.header.discuss'), value: 'discuss' },
          {
            disabled: !finalized,
            label: t('artboard.header.verify'),
            title: finalized ? undefined : t('artboard.header.verifyLocked'),
            value: 'verify',
          },
        ]}
        onChange={(value) => artboardActions.setMode(value as BoardMode)}
      />
      {finalized ? (
        <span {...stylex.props(styles.chip, styles.finalized)}>
          <LockIcon size="1em" strokeWidth={2} />
          {t('artboard.header.finalized')}
        </span>
      ) : (
        // A board without a task finalizes too: the task to accept against is made then.
        <Button
          icon={StampIcon}
          variant={'primary'}
          {...stylex.props(styles.finalize)}
          onClick={() => createFinalizeModal(board.artboard.id)}
        >
          {narrow
            ? t('artboard.header.finalizeShort')
            : pendingLeft
              ? t('artboard.header.finalizePending', { count: pendingLeft })
              : t('artboard.header.finalize')}
        </Button>
      )}
    </Flexbox>
  );

  return (
    <HeaderBar
      afterExit={<ShareButton compact={narrow} />}
      narrow={narrow}
      review={review}
      stage={stage}
      beforeExit={
        <>
          {mode === 'verify' && (
            <ActionIcon
              active={verifyOpen}
              icon={ClipboardCheckIcon}
              size={toolSize}
              title={t('artboard.header.verifyPanel')}
              onClick={() => artboardActions.setVerifyOpen(!verifyOpen)}
            />
          )}
          {gallery && <OpenConversation onLeave={onClose} />}
        </>
      }
      onClose={onClose}
      onExitFullscreen={onExitFullscreen}
    >
      {identity}
    </HeaderBar>
  );
};

export default Header;

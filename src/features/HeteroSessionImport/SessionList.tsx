import type { HeteroSessionDigest } from '@lobechat/types';
import { ClaudeCode, Codex } from '@lobehub/icons';
import { Button, Checkbox, Flexbox, Icon, Spin, Tag, Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { Check, RotateCcw, X } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { densityTokens } from '@/styles/density.stylex';

import { baseName, fmtTokens, type ImportRowState, selectable, type SessionStatus } from './utils';

const styles = stylex.create({
  row: {
    backgroundColor: { ':hover': cssVar.colorFillQuaternary, 'default': null },
    borderRadius: cssVar.borderRadius,
    paddingBlock: 10,
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
  rowDim: {
    opacity: 0.45,
  },
});

const BRAND = { 'claude-code': ClaudeCode, 'codex': Codex } as const;

const StatusTag = memo<{ status: SessionStatus }>(({ status }) => {
  const { t } = useTranslation('topic');
  switch (status) {
    case 'syncable': {
      return (
        <Tooltip title={t('heteroImport.badge.syncableTip')}>
          <Tag color="blue" size="small">
            {t('heteroImport.badge.syncable')}
          </Tag>
        </Tooltip>
      );
    }
    case 'imported': {
      return <Tag size="small">{t('heteroImport.badge.imported')}</Tag>;
    }
    case 'linked': {
      return (
        <Tooltip title={t('heteroImport.badge.linkedTip')}>
          <Tag size="small">{t('heteroImport.badge.linked')}</Tag>
        </Tooltip>
      );
    }
    default: {
      return null;
    }
  }
});

const ImportState = memo<{ onRetry: () => void; showRetry: boolean; state?: ImportRowState }>(
  ({ state, showRetry, onRetry }) => {
    const { t } = useTranslation('topic');
    if (!state || state === 'pending')
      return (
        <Text fontSize={12} type="secondary">
          {t('heteroImport.state.pending')}
        </Text>
      );
    if (state === 'running')
      return (
        <Flexbox horizontal align="center" gap={6}>
          <Spin size="small" />
          <Text fontSize={12} type="secondary">
            {t('heteroImport.state.running')}
          </Text>
        </Flexbox>
      );
    if (state.ok && state.skipped)
      return (
        <Text fontSize={12} type="secondary">
          {t(
            state.skipped === 'other_scope'
              ? 'heteroImport.state.skippedOtherScope'
              : 'heteroImport.state.skipped',
          )}
        </Text>
      );
    if (state.ok)
      return (
        <Flexbox horizontal align="center" gap={4} style={{ fontSize: 12 }}>
          <Icon icon={Check} style={{ color: 'var(--lobe-color-success, #52c41a)' }} />
          <Text fontSize={12} type="success">
            {t('heteroImport.state.inserted', { count: state.inserted })}
          </Text>
        </Flexbox>
      );
    if (showRetry)
      return (
        <Button icon={<Icon icon={RotateCcw} />} size="small" onClick={onRetry}>
          {t('heteroImport.retry')}
        </Button>
      );
    return (
      <Flexbox horizontal align="center" gap={4} style={{ fontSize: 12 }}>
        <Icon icon={X} style={{ color: 'var(--lobe-color-error, #ff4d4f)' }} />
        <Text fontSize={12} type="danger">
          {t('heteroImport.state.failed')}
        </Text>
      </Flexbox>
    );
  },
);

export interface SessionListItem {
  digest: HeteroSessionDigest;
  status: SessionStatus;
}

interface SessionRowProps {
  checked: boolean;
  importing: boolean;
  importState?: ImportRowState;
  item: SessionListItem;
  onRetry: (sessionId: string) => void;
  onToggle: (sessionId: string) => void;
  showDir: boolean;
  showRetry: boolean;
}

export const SessionRow = memo<SessionRowProps>(
  ({ item, checked, importing, importState, onRetry, onToggle, showDir, showRetry }) => {
    const { t } = useTranslation('topic');
    const { digest, status } = item;
    const canPick = selectable(status) && !importing;
    const dim = !selectable(status);
    const Brand = BRAND[digest.source];

    return (
      <Flexbox
        horizontal
        align="center"
        className={stylex.props(styles.row, dim && styles.rowDim).className}
        data-session-row={digest.sessionId}
        gap={12}
        style={{ cursor: canPick ? 'pointer' : 'default' }}
        onClick={() => canPick && onToggle(digest.sessionId)}
      >
        {!importing && (
          <Checkbox
            checked={checked}
            disabled={!selectable(status)}
            onChange={() => onToggle(digest.sessionId)}
            onClick={(e) => e.stopPropagation()}
          />
        )}
        <Flexbox gap={2} style={{ flex: 1, minWidth: 0 }}>
          <Flexbox horizontal align="center" gap={8}>
            {showDir && <Brand size="1em" style={{ flex: 'none', opacity: 0.75 }} />}
            <Text ellipsis>{digest.title || digest.firstPrompt || digest.sessionId}</Text>
            <StatusTag status={status} />
          </Flexbox>
          <Flexbox horizontal align="center" gap={10}>
            {digest.endAt && (
              <Text fontSize={12} type="secondary">
                {dayjs(digest.endAt).format('MM-DD HH:mm')}
              </Text>
            )}
            <Text fontSize={12} type="secondary">
              {t('heteroImport.meta.messages', { count: digest.messageCount })}
            </Text>
            {digest.tokens ? (
              <Text fontSize={12} type="secondary">
                {t('heteroImport.meta.tokens', { tokens: fmtTokens(digest.tokens) })}
              </Text>
            ) : null}
            {digest.gitBranch && (
              <Text ellipsis fontSize={12} type="secondary">
                {digest.gitBranch}
              </Text>
            )}
            {showDir && (
              <Text fontSize={12} type="secondary">
                {baseName(digest.workingDirectory ?? '')}
              </Text>
            )}
          </Flexbox>
        </Flexbox>
        {importing && (
          <ImportState
            showRetry={showRetry}
            state={importState}
            onRetry={() => onRetry(digest.sessionId)}
          />
        )}
      </Flexbox>
    );
  },
);

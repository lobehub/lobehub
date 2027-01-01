'use client';

import {
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
  type InboundWebhookBranchInput,
  type InboundWebhookBranchItem,
  type InboundWebhookItem,
  MAX_INBOUND_WEBHOOK_BRANCH_TARGETS,
  WEBHOOK_BRANCH_CONDITION_MAX,
  WEBHOOK_ROUTE_INSTRUCTIONS_MAX,
} from '@lobechat/types';
import {
  ActionIcon,
  Button,
  createModal,
  Flexbox,
  Icon,
  type ModalInstance,
  Select,
  Switch,
  Text,
  TextArea,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { t as translate } from 'i18next';
import { BanIcon, PlusIcon, SlidersHorizontalIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { ICON_SIZE } from '@/const/iconSize';
import { inboundWebhookService } from '@/services/inboundWebhook';

import ChannelPicker, { type RouteChannelOption } from './ChannelPicker';
import { useWebhookDeliveryTargets, webhookDeliveryTargets } from './deliveryTargets';
import FormField from './FormField';
import {
  type DraftRouteMeta,
  firstAvailableThreadId,
  routeTargetKey,
  takenBranchTargets,
} from './routeTarget';

const styles = stylex.create({
  emptyBox: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    paddingBlock: '8px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    fontSize: '13px',
    color: cssVar.colorTextSecondary,
  },
  hint: {
    fontSize: '12px',
    lineHeight: 1.5,
    color: cssVar.colorTextSecondary,
  },
  targetCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    paddingBlock: '8px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorFillQuaternary,
  },
});

interface TargetDraftRow {
  channel?: RouteChannelOption;
  enabled: boolean;
  formatOpen: boolean;
  instructions: string;
  rowId: string;
  targetId?: string;
  threadId?: string;
  unlistedThreadTitle?: string | null;
}

interface BaseBranchFormProps {
  agentId: string;
  /** Edit this branch; absent: add a new conditional branch. */
  branch?: InboundWebhookBranchItem;
  /** Start with one empty Channel row when opening an empty fallback branch to add a Channel. */
  defaultAddTarget?: boolean;
  /** Whether the webhook already has conditional (`if / else-if`) branches above `else`. */
  hasConditionalBranches?: boolean;
}

interface PersistedBranchFormProps extends BaseBranchFormProps {
  item: InboundWebhookItem;
  onSaved: (item: InboundWebhookItem) => void;
}

interface DraftBranchFormProps extends BaseBranchFormProps {
  onDraftSaved: (input: InboundWebhookBranchInput, metas: DraftRouteMeta[]) => void;
}

export type BranchFormProps = PersistedBranchFormProps | DraftBranchFormProps;

let nextDraftRowSeq = 1;
const makeEmptyRow = (): TargetDraftRow => ({
  enabled: true,
  formatOpen: false,
  instructions: '',
  rowId: `draft_row_${nextDraftRowSeq++}`,
});

const initialRowsOf = (
  branch: InboundWebhookBranchItem | undefined,
  defaultAddTarget: boolean | undefined,
): TargetDraftRow[] => {
  if (!branch) return [makeEmptyRow()];
  if (branch.targets.length === 0) return defaultAddTarget ? [makeEmptyRow()] : [];
  return branch.targets.map((target) => ({
    channel: {
      id: target.channelId,
      isDirect: target.isDirect || target.channelId === INBOUND_WEBHOOK_DIRECT_CHANNEL,
      title: target.channelTitle,
    },
    enabled: target.enabled !== false,
    formatOpen: Boolean(target.instructions.trim()),
    instructions: target.instructions,
    rowId: target.id,
    targetId: target.id,
    threadId: target.threadId ?? undefined,
    unlistedThreadTitle: target.threadTitle,
  }));
};

const BranchForm = (props: BranchFormProps) => {
  const { agentId, branch, defaultAddTarget, hasConditionalBranches } = props;
  const { t } = useTranslation('agent');
  const { close } = useModalContext();
  const { targets } = useWebhookDeliveryTargets(agentId);
  const channels = targets.data?.channels ?? [];
  const directChannel = targets.data?.directChannel;
  const loading = targets.data === undefined && !targets.error;

  const isFallback = Boolean(branch?.fallback);
  const [condition, setCondition] = useState(branch?.condition ?? '');
  const [rows, setRows] = useState<TargetDraftRow[]>(() => initialRowsOf(branch, defaultAddTarget));
  const [showTargetSwitch] = useState(() =>
    Boolean(branch?.targets.some((target) => target.enabled === false)),
  );
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<InlineErrorState | null>(null);

  const missingCondition = !isFallback && !condition.trim();
  const hasUnpickedRow = rows.some((row) => !row.channel);
  const atTargetLimit = rows.length >= MAX_INBOUND_WEBHOOK_BRANCH_TARGETS;

  const takenExcept = (rowId: string) =>
    takenBranchTargets(
      rows
        .filter((row) => row.rowId !== rowId && Boolean(row.channel))
        .map((row) => ({
          channelId: row.channel!.id,
          id: row.rowId,
          isDirect: row.channel!.isDirect,
          threadId: row.threadId,
        })),
    );

  const updateRow = (rowId: string, patch: Partial<TargetDraftRow>) => {
    setRows((current) =>
      current.map((entry) => (entry.rowId === rowId ? { ...entry, ...patch } : entry)),
    );
  };

  const pickRowChannel = (row: TargetDraftRow, next: RouteChannelOption) => {
    if (next.id === row.channel?.id && Boolean(next.isDirect) === Boolean(row.channel?.isDirect))
      return;
    const taken = takenExcept(row.rowId);
    if (next.isDirect) {
      updateRow(row.rowId, { channel: next, threadId: undefined, unlistedThreadTitle: null });
      return;
    }
    const target = channels.find((entry) => entry.channelId === next.id);
    updateRow(row.rowId, {
      channel: next,
      threadId: target ? firstAvailableThreadId(target, taken) : undefined,
      unlistedThreadTitle: null,
    });
  };

  const removeRow = (rowId: string) => {
    setRows((current) => current.filter((entry) => entry.rowId !== rowId));
  };

  const addRow = () => {
    if (atTargetLimit) return;
    setRows((current) => [...current, makeEmptyRow()]);
  };

  const submit = async () => {
    setSubmitted(true);
    if (missingCondition || hasUnpickedRow) return;
    setSaving(true);
    setError(null);
    try {
      const input: InboundWebhookBranchInput = {
        ...(!isFallback ? { condition: condition.trim() } : {}),
        enabled: branch?.enabled ?? true,
        ...(isFallback ? { fallback: true } : {}),
        ...(branch ? { id: branch.id } : {}),
        targets: rows.map((row) => ({
          channelId: row.channel!.id,
          enabled: row.enabled,
          ...(row.targetId ? { id: row.targetId } : {}),
          ...(row.instructions.trim() ? { instructions: row.instructions.trim() } : {}),
          ...(row.threadId ? { threadId: row.threadId } : {}),
        })),
      };

      if ('item' in props) {
        const result = await inboundWebhookService.upsertBranch(props.item.id, input);
        props.onSaved(result.item);
        toast.success(t(branch ? 'webhook.branch.form.saved' : 'webhook.branch.form.added'));
      } else {
        const metas: DraftRouteMeta[] = rows.map((row) => {
          const selectedGroup = row.channel?.isDirect
            ? undefined
            : channels.find((entry) => entry.channelId === row.channel?.id);
          const selectedThread = selectedGroup?.threads.find(
            (entry) => entry.threadId === row.threadId,
          );
          const threadTitle = selectedThread
            ? selectedThread.title
            : row.threadId
              ? (row.unlistedThreadTitle ?? null)
              : null;
          return {
            channelTitle: row.channel!.title,
            ...(row.channel!.isDirect ? { isDirect: true } : {}),
            threadTitle,
          };
        });
        props.onDraftSaved(input, metas);
      }
      close();
    } catch (err) {
      console.error(err);
      setError(toInlineError(t('webhook.route.form.saveFailed'), err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flexbox gap={20}>
      {isFallback ? (
        <span {...stylex.props(styles.hint)}>
          {t(
            hasConditionalBranches
              ? 'webhook.branch.form.elseHint'
              : 'webhook.branch.form.unconditionalHint',
          )}
        </span>
      ) : (
        <FormField
          hint={t('webhook.branch.form.condition.hint')}
          label={t('webhook.branch.form.condition.label')}
          error={
            submitted && missingCondition ? t('webhook.branch.form.condition.required') : undefined
          }
        >
          <TextArea
            aria-invalid={submitted && missingCondition}
            aria-label={t('webhook.branch.form.condition.label')}
            autoSize={{ maxRows: 6, minRows: 2 }}
            maxLength={WEBHOOK_BRANCH_CONDITION_MAX}
            placeholder={t('webhook.branch.form.condition.placeholder')}
            value={condition}
            onChange={(event) => setCondition(event.target.value)}
          />
        </FormField>
      )}

      <Flexbox gap={8}>
        <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
          <Text weight={500}>{t('webhook.branch.form.targets.label')}</Text>
          <Button
            disabled={atTargetLimit}
            icon={PlusIcon}
            size={'small'}
            variant={'ghost'}
            onClick={addRow}
          >
            {t('webhook.branch.form.targets.add')}
          </Button>
        </Flexbox>

        {rows.length === 0 ? (
          <div {...stylex.props(styles.emptyBox)}>
            <Icon icon={BanIcon} size={ICON_SIZE.sm} />
            <span>
              {t(
                isFallback
                  ? 'webhook.branch.form.targets.elseIgnoreHint'
                  : 'webhook.branch.form.targets.ignoreHint',
              )}
            </span>
          </div>
        ) : (
          <Flexbox gap={8}>
            {rows.map((row) => {
              const taken = takenExcept(row.rowId);
              const selectedChannel = row.channel?.isDirect
                ? undefined
                : channels.find((entry) => entry.channelId === row.channel?.id);
              const showThreadPicker = Boolean(
                selectedChannel && selectedChannel.threads.length > 0,
              );
              const keepUnlistedThread =
                Boolean(row.threadId) &&
                (!selectedChannel ||
                  !selectedChannel.threads.some((entry) => entry.threadId === row.threadId));
              const missingChannel = submitted && !row.channel;
              const hasCustomInstructions = Boolean(row.instructions.trim());

              return (
                <div key={row.rowId} {...stylex.props(styles.targetCard)}>
                  <Flexbox horizontal align={'center'} gap={8}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <ChannelPicker
                        channels={channels}
                        directChannel={directChannel}
                        error={targets.error}
                        invalid={missingChannel}
                        loading={loading}
                        taken={taken}
                        value={row.channel}
                        onChange={(next) => pickRowChannel(row, next)}
                        onRetry={() => {
                          void webhookDeliveryTargets.revalidate(agentId);
                        }}
                      />
                    </div>
                    {showTargetSwitch && (
                      <Switch
                        checked={row.enabled}
                        size={'small'}
                        aria-label={t(
                          row.enabled
                            ? 'webhook.route.actions.pause'
                            : 'webhook.route.actions.resume',
                        )}
                        title={t(
                          row.enabled
                            ? 'webhook.route.actions.pause'
                            : 'webhook.route.actions.resume',
                        )}
                        onChange={(enabled) => updateRow(row.rowId, { enabled })}
                      />
                    )}
                    <Button
                      icon={SlidersHorizontalIcon}
                      size={'small'}
                      variant={row.formatOpen || hasCustomInstructions ? 'outline' : 'ghost'}
                      onClick={() => updateRow(row.rowId, { formatOpen: !row.formatOpen })}
                    >
                      {t('webhook.branch.form.targetInstructions.toggle')}
                    </Button>
                    <ActionIcon
                      aria-label={t('webhook.branch.form.targets.remove')}
                      icon={Trash2Icon}
                      size={'small'}
                      title={t('webhook.branch.form.targets.remove')}
                      onClick={() => removeRow(row.rowId)}
                    />
                  </Flexbox>

                  {missingChannel && (
                    <InlineErrorText>{t('webhook.route.form.channel.required')}</InlineErrorText>
                  )}

                  {showThreadPicker && selectedChannel && (
                    <Select
                      aria-label={t('webhook.delivery.thread')}
                      value={row.threadId ?? 'timeline'}
                      options={[
                        {
                          disabled: taken.has(routeTargetKey(selectedChannel.channelId)),
                          label: t('webhook.delivery.timeline'),
                          value: 'timeline',
                        },
                        ...(keepUnlistedThread && row.threadId
                          ? [
                              {
                                label:
                                  row.unlistedThreadTitle?.trim() ||
                                  t('webhook.route.target.untitledThread'),
                                value: row.threadId,
                              },
                            ]
                          : []),
                        ...selectedChannel.threads.map((thread) => ({
                          disabled: taken.has(
                            routeTargetKey(selectedChannel.channelId, thread.threadId),
                          ),
                          label: thread.title?.trim() || t('webhook.delivery.untitledThread'),
                          value: thread.threadId,
                        })),
                      ]}
                      onChange={(value) => {
                        if (!value) return;
                        updateRow(row.rowId, {
                          threadId: value === 'timeline' ? undefined : value,
                        });
                      }}
                    />
                  )}

                  {!showThreadPicker && keepUnlistedThread && (
                    <span {...stylex.props(styles.hint)}>
                      {t('webhook.route.form.thread.hint', {
                        thread:
                          row.unlistedThreadTitle?.trim() ||
                          t('webhook.route.target.untitledThread'),
                      })}
                    </span>
                  )}

                  {row.formatOpen && (
                    <Flexbox gap={6}>
                      <span {...stylex.props(styles.hint)}>
                        {t('webhook.branch.form.targetInstructions.hint')}
                      </span>
                      <TextArea
                        aria-label={t('webhook.branch.form.targetInstructions.label')}
                        autoSize={{ maxRows: 5, minRows: 2 }}
                        maxLength={WEBHOOK_ROUTE_INSTRUCTIONS_MAX}
                        placeholder={t('webhook.branch.form.targetInstructions.placeholder')}
                        value={row.instructions}
                        onChange={(event) =>
                          updateRow(row.rowId, { instructions: event.target.value })
                        }
                      />
                    </Flexbox>
                  )}
                </div>
              );
            })}
          </Flexbox>
        )}

        <span {...stylex.props(styles.hint)}>{t('webhook.branch.form.targets.parallelHint')}</span>
      </Flexbox>

      {error && <InlineErrorText detail={error.detail}>{error.summary}</InlineErrorText>}
      <Button block loading={saving} variant={'primary'} onClick={submit}>
        {t(branch ? 'webhook.form.save' : 'webhook.branch.form.addSubmit')}
      </Button>
    </Flexbox>
  );
};

/** Add or edit an `if / else-if / else` delivery branch (with parallel Channel targets). */
export const openWebhookBranchModal = (props: BranchFormProps): ModalInstance => {
  const titleKey = props.branch
    ? props.branch.fallback
      ? 'webhook.branch.form.editElseTitle'
      : 'webhook.branch.form.editTitle'
    : 'webhook.branch.form.addTitle';
  return createModal({
    content: <BranchForm {...props} />,
    footer: null,
    styles: { content: { paddingBlock: 16, paddingInline: 24 } },
    title: translate(titleKey, { ns: 'agent' }),
    width: 'min(92vw, 580px)',
  });
};

export const openWebhookRouteModal = openWebhookBranchModal;

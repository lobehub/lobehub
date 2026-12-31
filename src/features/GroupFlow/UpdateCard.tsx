'use client';

import { diffFlowConfig, isSameFlowConfig } from '@lobechat/builtin-tool-group-management';
import type { GroupFlowConfigSnapshot, GroupFlowUpdateState } from '@lobechat/types';
import { Button, Flexbox, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { PlayIcon, Undo2Icon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useConversationStore } from '@/features/Conversation/store';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';

import ChangeText from './ChangeText';
import { FlowAvatars } from './FlowAvatar';
import { useGroupPanelStore } from './store';
import { useFlowRuns } from './useFlowRuns';
import { useFlowTalk } from './useFlowTalk';
import { useFlowText } from './useFlowText';

const styles = stylex.create({
  actions: { paddingBlock: '6px', paddingInline: '6px' },
  avatars: { display: 'inline-flex', marginInlineEnd: '6px', verticalAlign: 'middle' },
  before: { color: cssVar.colorTextQuaternary, textDecoration: 'line-through' },
  criteria: { marginBlockStart: '4px' },
  label: { flex: 'none', maxWidth: '40%' },
  line: {
    minHeight: '36px',
    paddingBlock: '8px',
    paddingInline: '12px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  link: {
    cursor: 'pointer',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
  },
  quiet: { color: cssVar.colorTextSecondary },
  root: {
    overflow: 'hidden',
    width: '100%',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '10px',
    backgroundColor: cssVar.colorBgContainer,
  },
  summary: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
  },
  value: { flex: '1', overflowWrap: 'anywhere', minWidth: 0 },
});

/** The first version of a flow is long; its steps are in the panel. */
const MAX_LINES = 8;

const People = memo<{ agentIds?: string[]; groupId: string }>(({ agentIds, groupId }) =>
  agentIds?.length ? (
    <span {...stylex.props(styles.avatars)}>
      <FlowAvatars agentIds={agentIds} groupId={groupId} size={18} />
    </span>
  ) : null,
);
People.displayName = 'FlowUpdatePeople';

/** What the leader changed in the flow, with a way to try it and to take it back. */
const UpdateCard = memo<{ state?: GroupFlowUpdateState }>(({ state }) => {
  const { t } = useTranslation('agentGroup');
  const context = useConversationStore((s) => s.context);
  const groupId = context.groupId ?? '';
  const config = useAgentGroupStore((s) => agentGroupByIdSelectors.groupById(groupId)(s)?.config);
  const updateGroupFlow = useAgentGroupStore((s) => s.updateGroupFlow);
  const openStep = useGroupPanelStore((s) => s.openStep);
  const openTab = useGroupPanelStore((s) => s.openTab);
  const { latest } = useFlowRuns(context);
  const { say } = useFlowTalk(context);
  const { describeChange } = useFlowText(groupId, context.agentId);
  const [busy, setBusy] = useState(false);

  if (state?.type !== 'updateFlow') return null;

  const steps = { after: state.after.flow?.steps ?? [], before: state.before.flow?.steps ?? [] };
  const changes = diffFlowConfig(state.before, state.after);
  const lines = changes.flatMap((change) => describeChange(change, steps));
  if (lines.length === 0) return null;

  const current: GroupFlowConfigSnapshot = { flow: config?.flow, limits: config?.limits };
  const isCurrent = isSameFlowConfig(current, state.after);
  const isUndone = !isCurrent && isSameFlowConfig(current, state.before);
  const changedSteps = [
    ...new Set(
      changes.flatMap((change) =>
        change.kind === 'added' || change.kind === 'changed' ? [change.step.id] : [],
      ),
    ),
  ];
  const onlyStep =
    steps.before.length > 0 && changedSteps.length === 1
      ? steps.after.find((step, index) => {
          if (step.id !== changedSteps[0] || step.type !== 'agents') return false;
          // A later step has nothing to work on until the ones before it ran.
          return index === 0 || !!latest?.steps[index - 1]?.executions.length;
        })
      : undefined;
  const canTry = isCurrent && changedSteps.length > 0 && latest?.status !== 'running';

  const undo = async () => {
    setBusy(true);
    try {
      await updateGroupFlow(groupId, {
        flow: state.before.flow ?? null,
        limits: state.before.limits ?? null,
      });
    } catch {
      toast.error(t('flow.change.undoFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Flexbox data-testid={'flow-update-card'} {...stylex.props(styles.root)}>
      {lines.slice(0, MAX_LINES).map((line) => (
        <Flexbox
          horizontal
          align={'baseline'}
          gap={10}
          key={line.key}
          onClick={() => {
            if (line.stepId) openStep(line.stepId);
            else if (line.key.startsWith('limit')) openTab('profile');
            else openTab('flow');
          }}
          {...stylex.props(styles.line, styles.link)}
        >
          <Text ellipsis weight={500} {...stylex.props(styles.label)}>
            {line.label}
          </Text>
          <div {...stylex.props(styles.value)}>
            {line.field && <span {...stylex.props(styles.quiet)}>{line.field} </span>}
            {line.isProse ? (
              <ChangeText after={line.after ?? ''} before={line.before} />
            ) : (
              <>
                {line.before && (
                  <>
                    <People agentIds={line.beforeAgentIds} groupId={groupId} />
                    <span {...stylex.props(styles.before)}>{line.before}</span>
                  </>
                )}
                {line.before && line.after && <span {...stylex.props(styles.quiet)}> → </span>}
                {!line.text && <People agentIds={line.agentIds} groupId={groupId} />}
                {line.after}
              </>
            )}
            {line.text && (
              <div {...stylex.props(styles.quiet, styles.summary)}>
                <People agentIds={line.agentIds} groupId={groupId} />
                {line.text}
              </div>
            )}
            {line.passCriteria && (
              <div {...stylex.props(styles.criteria)}>
                <span {...stylex.props(styles.quiet)}>{t('flow.step.passes')}</span>
                <ChangeText after={line.passCriteria} />
              </div>
            )}
          </div>
        </Flexbox>
      ))}
      {lines.length > MAX_LINES && (
        <Flexbox onClick={() => openTab('flow')} {...stylex.props(styles.line, styles.link)}>
          <Text type={'secondary'}>
            {t('flow.change.more', { count: lines.length - MAX_LINES })}
          </Text>
        </Flexbox>
      )}
      <Flexbox horizontal align={'center'} gap={4} {...stylex.props(styles.actions)}>
        {canTry && (
          <Button
            icon={PlayIcon}
            size={'small'}
            variant={onlyStep ? 'secondary' : 'primary'}
            onClick={() =>
              void say(
                onlyStep
                  ? t('flow.say.tryStep', {
                      number: steps.after.indexOf(onlyStep) + 1,
                      title: onlyStep.title,
                    })
                  : t('flow.say.tryRun'),
              )
            }
          >
            {onlyStep ? t('flow.change.tryStep') : t('flow.change.tryRun')}
          </Button>
        )}
        {isCurrent && (
          <Button icon={Undo2Icon} loading={busy} size={'small'} variant={'ghost'} onClick={undo}>
            {t('flow.change.undo')}
          </Button>
        )}
        {!isCurrent && (
          <Text fontSize={12} style={{ paddingInline: 6 }} type={'secondary'}>
            {isUndone ? t('flow.change.undone') : t('flow.change.replaced')}
          </Text>
        )}
      </Flexbox>
    </Flexbox>
  );
});

UpdateCard.displayName = 'FlowUpdateCard';

export default UpdateCard;

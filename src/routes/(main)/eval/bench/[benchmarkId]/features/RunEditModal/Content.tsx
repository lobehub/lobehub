'use client';

import { AGENT_PROFILE_URL, DEFAULT_INBOX_AVATAR, INBOX_SESSION_ID } from '@lobechat/const';
import type { AgentEvalRunStatus, EvalRunInputConfig } from '@lobechat/types';
import {
  Accordion,
  ActionIcon,
  Flexbox,
  Input,
  InputNumber,
  Select,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { Form, useForm, useWatch } from '@lobehub/ui/form';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { SquareArrowOutUpRight } from 'lucide-react';
import { type FC, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import AgentAvatar from '@/components/AgentAvatar';
import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { agentService } from '@/services/agent';
import { datasetSelectors, useEvalStore } from '@/store/eval';

const MAX_TIMEOUT_MINUTES = 240;

const styles = stylex.create({
  hint: {
    display: 'inline-block',
    marginBlockStart: '4px',
    fontSize: cssVar.fontSizeSM,
    color: cssVar.colorTextQuaternary,
  },
});

interface AgentOption {
  avatar?: string | null;
  backgroundColor?: string | null;
  description?: string | null;
  id: string;
  title?: string | null;
}

export interface RunEditContentProps {
  formId: string;
  onLoadingChange?: (loading: boolean) => void;
  run: {
    config?: { k?: number; maxSteps?: number; timeout?: number } | null;
    datasetId: string;
    id: string;
    name?: string | null;
    status: AgentEvalRunStatus;
    targetAgentId?: string | null;
  };
}

const RunEditContent: FC<RunEditContentProps> = ({ formId, onLoadingChange, run }) => {
  const { t } = useTranslation('eval');
  const { t: tChat } = useTranslation('chat');
  const { close } = useModalContext();

  const navigate = useWorkspaceAwareNavigate();
  const activeWorkspaceSlug = useActiveWorkspaceSlug();
  const { benchmarkId } = useParams<{ benchmarkId: string }>();
  const updateRun = useEvalStore((s) => s.updateRun);
  const datasetList = useEvalStore(datasetSelectors.datasetList(benchmarkId));
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [loadingAgents, setLoadingAgents] = useState(false);
  /** Save failure shown below the form; the modal stays open with the user's input. */
  const [error, setError] = useState<InlineErrorState | null>(null);

  const canChangeConfig = run?.status === 'idle';
  const isFinished = run?.status === 'completed';

  const currentDataset = useMemo(
    () => datasetList.find((ds) => ds.id === run?.datasetId),
    [datasetList, run?.datasetId],
  );

  useEffect(() => {
    if (!canChangeConfig) return;
    setLoadingAgents(true);
    agentService
      // The inbox is added locally as `inboxAgent` just below; asking the query
      // for it as well would offer Lobe AI twice under two different ids.
      .queryAgents({ includeInbox: false })
      .then((list) => setAgents(list as AgentOption[]))
      .finally(() => setLoadingAgents(false));
  }, [canChangeConfig]);

  const inboxAgent: AgentOption = useMemo(
    () => ({
      avatar: DEFAULT_INBOX_AVATAR,
      id: INBOX_SESSION_ID,
      title: tChat('inbox.title'),
    }),
    [tChat],
  );

  const allAgents = useMemo(() => [inboxAgent, ...agents], [inboxAgent, agents]);

  const agentOptions = useMemo(
    () =>
      allAgents.map((agent) => ({
        label: (
          <span style={{ alignItems: 'center', display: 'inline-flex', gap: 8 }}>
            <AgentAvatar
              agentId={agent.id}
              avatar={agent.avatar || undefined}
              background={agent.backgroundColor || undefined}
              name={agent.title || undefined}
              shape={'circle'}
              size={20}
              title={agent.title || ''}
            />
            <span>{agent.title}</span>
          </span>
        ),
        title: agent.title || '',
        value: agent.id,
      })),
    [allAgents],
  );

  const handleOpenAgent = useCallback(
    (agentId: string, e: React.MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
      window.open(
        buildWorkspaceAwarePath(AGENT_PROFILE_URL(agentId), activeWorkspaceSlug),
        `agent_${agentId}`,
        'noopener,noreferrer',
      );
    },
    [activeWorkspaceSlug],
  );

  const handleFinish = async (values: any) => {
    setError(null);
    onLoadingChange?.(true);
    try {
      const config: EvalRunInputConfig = {};
      if (!isFinished) {
        if (values.maxSteps != null) config.maxSteps = values.maxSteps;
        if (values.timeoutMinutes != null) config.timeout = values.timeoutMinutes * 60_000;
        if (values.k != null) config.k = values.k;
      }

      await updateRun({
        config: Object.keys(config).length > 0 ? config : undefined,
        id: run.id,
        name: values.name,
        targetAgentId: canChangeConfig ? values.targetAgentId : undefined,
      });
      toast.success(t('run.edit.success'));
      close();
    } catch (cause) {
      console.error('Failed to update eval run:', cause);
      setError(toInlineError(t('run.edit.failedRetry'), cause));
    } finally {
      onLoadingChange?.(false);
    }
  };

  const form = useForm({
    initialValues: {
      k: run.config?.k,
      maxSteps: run.config?.maxSteps,
      name: run.name,
      targetAgentId: run.targetAgentId,
      timeoutMinutes: run.config?.timeout ? run.config.timeout / 60_000 : undefined,
    },
    onSubmit: handleFinish,
    onValuesChange: () => setError(null),
  });
  const kValue = useWatch(form, 'k') ?? 1;

  return (
    <Form form={form} id={formId} layout="vertical">
      <Form.Field label={t('run.create.dataset')}>
        <Flexbox horizontal align={'center'} gap={8}>
          <span>{currentDataset?.name || run.datasetId}</span>
          {currentDataset?.testCaseCount !== undefined && (
            <span style={{ color: cssVar.colorTextQuaternary, fontSize: 12 }}>
              {t('run.create.caseCount', { count: currentDataset.testCaseCount })}
            </span>
          )}
          {benchmarkId && (
            <ActionIcon
              icon={SquareArrowOutUpRight}
              size="small"
              title={t('dataset.detail.viewDetail')}
              onClick={() => navigate(`/eval/bench/${benchmarkId}/datasets/${run.datasetId}`)}
            />
          )}
        </Flexbox>
      </Form.Field>

      <Form.Field label={t('run.create.name')} name="name">
        <Input placeholder={t('run.create.name.placeholder')} variant="filled" />
      </Form.Field>

      {canChangeConfig && (
        <Form.Field
          label={t('run.create.agent')}
          name="targetAgentId"
          required={t('run.create.agent.required')}
        >
          <Select
            allowClear
            showSearch
            loading={loadingAgents}
            options={agentOptions}
            placeholder={t('run.create.agent.placeholder')}
            variant="filled"
            optionRender={(option) => (
              <span
                style={{
                  alignItems: 'center',
                  display: 'flex',
                  gap: 8,
                  justifyContent: 'space-between',
                }}
              >
                {option.label}
                <ActionIcon
                  icon={SquareArrowOutUpRight}
                  size="small"
                  onClick={(e) => handleOpenAgent(option.value as string, e)}
                />
              </span>
            )}
          />
        </Form.Field>
      )}

      <Accordion
        keepMounted
        defaultValue={[]}
        indicatorPlacement="inline"
        styles={{ header: { paddingBlock: 8, paddingInline: 4 } }}
        items={[
          {
            children: (
              <Flexbox gap={16} style={{ paddingTop: 8 }}>
                <Form.Field
                  label={t('run.config.k')}
                  name="k"
                  style={{ paddingBlock: 0 }}
                  extra={
                    <span {...stylex.props(styles.hint)}>
                      {t('run.config.k.hint', { k: kValue })}
                    </span>
                  }
                >
                  <InputNumber
                    disabled={isFinished}
                    max={10}
                    min={1}
                    step={1}
                    style={{ width: '100%' }}
                    variant="filled"
                  />
                </Form.Field>
                <Form.Field
                  label={t('run.config.maxSteps')}
                  name="maxSteps"
                  style={{ paddingBlock: 0 }}
                  extra={
                    <span {...stylex.props(styles.hint)}>{t('run.config.maxSteps.hint')}</span>
                  }
                >
                  <InputNumber
                    disabled={isFinished}
                    max={1000}
                    min={1}
                    step={10}
                    style={{ width: '100%' }}
                    variant="filled"
                  />
                </Form.Field>
                <Form.Field
                  label={t('run.config.timeout')}
                  name="timeoutMinutes"
                  style={{ paddingBlock: 0 }}
                >
                  <InputNumber
                    disabled={isFinished}
                    max={MAX_TIMEOUT_MINUTES}
                    min={1}
                    style={{ width: '100%' }}
                    suffix={t('run.config.timeout.unit')}
                    variant="filled"
                  />
                </Form.Field>
              </Flexbox>
            ),
            key: 'advanced',
            title: t('run.create.advanced'),
          },
        ]}
      />
      {error && <InlineErrorText detail={error.detail}>{error.summary}</InlineErrorText>}
    </Form>
  );
};

export default RunEditContent;

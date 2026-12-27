'use client';

import type { AgentDocumentAudience } from '@lobechat/types';
import { Button, Center, Empty, Flexbox, Icon, SearchBar, Skeleton, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { ChevronLeftIcon, FileTextIcon, SearchXIcon } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { Virtuoso } from 'react-virtuoso';

import AsyncBoundary from '@/components/AsyncBoundary';
import { buildAgentProfileTabPath } from '@/features/AgentProfileTabs/tabOptions';
import { useClosestScrollParent } from '@/features/AgentTasks/AgentTaskList/useClosestScrollParent';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import {
  agentDocumentActions,
  agentDocumentSelectors,
  useAgentDocumentStore,
} from '@/store/agentDocument';

import DocumentRuleRow from './DocumentRuleRow';
import { filterRules, isConfigurable, LOAD_MODES, type LoadMode, orderRules } from './filterRules';
import { DOCUMENT_RULES_QUERY } from './navigation';
import RuleColumnHeader from './RuleColumnHeader';
import { ruleTableStyles } from './style';

const SKELETON_ROWS = 6;

const AUDIENCES = ['all', 'private'] as const satisfies AgentDocumentAudience[];

/**
 * How the agent uses the documents of its own knowledge base: whether the full text goes into
 * every reply, and in which conversations the document may be used at all.
 */
const AgentDocumentRules = memo(() => {
  const { t } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
  const [searchParams] = useSearchParams();
  const { allowed: canEdit } = usePermission('edit_own_content');
  const agentId = useAgentStore((s) => s.activeAgentId || '');
  const agentName = useAgentStore((s) => agentSelectors.getAgentMetaById(agentId)(s).title);

  const { error, revalidate } = agentDocumentActions.useFetchDocumentList(agentId);
  const documents = useAgentDocumentStore(agentDocumentSelectors.getDocumentList(agentId));

  const [keyword, setKeyword] = useState(() => searchParams.get(DOCUMENT_RULES_QUERY) ?? '');
  const [mode, setMode] = useState<LoadMode>();
  const [audience, setAudience] = useState<AgentDocumentAudience>();
  const { ref, scrollParent } = useClosestScrollParent();

  const shownIds = useRef<string[]>([]);
  const configurable = useMemo(
    () => orderRules(documents?.filter(isConfigurable) ?? [], shownIds.current),
    [documents],
  );
  useEffect(() => {
    shownIds.current = configurable.map(({ id }) => id);
  }, [configurable]);
  const rows = useMemo(
    () => filterRules(configurable, { audience, keyword, mode }),
    [audience, configurable, keyword, mode],
  );

  const modeOptions = LOAD_MODES.map((value) => ({
    label: t(`settingAgent.documentRules.mode.${value}`),
    value,
  }));
  const audienceOptions = AUDIENCES.map((value) => ({
    label: t(`settingAgent.documentRules.audience.${value}`),
    value,
  }));

  const clearFilters = () => {
    setKeyword('');
    setMode(undefined);
    setAudience(undefined);
  };

  return (
    <Flexbox gap={20} paddingBlock={'8px 48px'} ref={ref}>
      <Flexbox gap={4}>
        <Flexbox horizontal>
          <Button
            icon={<Icon icon={ChevronLeftIcon} />}
            size={'small'}
            style={{ marginInlineStart: -8 }}
            variant={'ghost'}
            onClick={() => navigate(buildAgentProfileTabPath(agentId, 'knowledge'))}
          >
            {t('settingAgent.knowledgePage.title')}
          </Button>
        </Flexbox>
        <Text fontSize={24} weight={600}>
          {t('settingAgent.documentRules.title')}
        </Text>
        <Text type={'secondary'}>
          {agentName
            ? t('settingAgent.documentRules.desc', { name: agentName })
            : t('settingAgent.documentRules.descUnnamed')}
        </Text>
      </Flexbox>

      <Flexbox as={'dl'} gap={8} style={{ margin: 0 }}>
        {(['mode', 'audience'] as const).map((key) => (
          <Flexbox gap={2} key={key}>
            <Text as={'dt'} weight={500}>
              {t(`settingAgent.documentRules.column.${key}`)}
            </Text>
            <Text as={'dd'} style={{ margin: 0 }} type={'secondary'}>
              {t(`settingAgent.documentRules.help.${key}`)}
            </Text>
          </Flexbox>
        ))}
      </Flexbox>

      <AsyncBoundary
        data={documents}
        error={error}
        isEmpty={configurable.length === 0}
        isLoading={!documents && !error}
        empty={
          <Center paddingBlock={64}>
            <Empty description={t('settingAgent.documentRules.empty')} icon={FileTextIcon} />
          </Center>
        }
        loading={
          <Flexbox gap={24}>
            {Array.from({ length: SKELETON_ROWS }, (_, index) => (
              <Skeleton height={16} key={index} width={'100%'} />
            ))}
          </Flexbox>
        }
        onRetry={() => void revalidate()}
      >
        <Flexbox gap={8}>
          <SearchBar
            allowClear
            placeholder={t('settingAgent.documentRules.search')}
            value={keyword}
            variant={'filled'}
            onInputChange={setKeyword}
          />
          <div {...stylex.props(ruleTableStyles.container)}>
            <div {...stylex.props(ruleTableStyles.grid, ruleTableStyles.head)}>
              <span {...stylex.props(ruleTableStyles.title)}>
                {t('settingAgent.documentRules.column.document', { count: rows.length })}
              </span>
              <RuleColumnHeader
                options={modeOptions}
                title={t('settingAgent.documentRules.column.mode')}
                value={mode}
                onChange={setMode}
              />
              <RuleColumnHeader
                options={audienceOptions}
                title={t('settingAgent.documentRules.column.audience')}
                value={audience}
                onChange={setAudience}
              />
              <span {...stylex.props(ruleTableStyles.wideOnly)}>
                {t('settingAgent.documentRules.column.maxTokens')}
              </span>
            </div>
            {rows.length === 0 ? (
              <Center paddingBlock={64}>
                <Empty
                  description={t('settingAgent.documentRules.noMatch')}
                  icon={SearchXIcon}
                  action={
                    <Button onClick={clearFilters}>
                      {t('settingAgent.documentRules.clearFilters')}
                    </Button>
                  }
                />
              </Center>
            ) : (
              <Virtuoso
                computeItemKey={(_, document) => document.id}
                customScrollParent={scrollParent}
                data={rows}
                increaseViewportBy={400}
                itemContent={(_, document) => (
                  <DocumentRuleRow
                    agentId={agentId}
                    audienceOptions={audienceOptions}
                    canEdit={canEdit}
                    document={document}
                    modeOptions={modeOptions}
                  />
                )}
              />
            )}
          </div>
        </Flexbox>
      </AsyncBoundary>
    </Flexbox>
  );
});

AgentDocumentRules.displayName = 'AgentDocumentRules';

export default AgentDocumentRules;

'use client';

import type { AgentDocumentAudience } from '@lobechat/types';
import { cssVar, Flexbox, Icon, InputNumber, Select, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { FileTextIcon, GlobeIcon } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { buildAgentDocumentPath } from '@/features/AgentDocumentPage/navigation';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import type { AgentDocumentListItem } from '@/services/agentDocument';

import type { LoadMode } from './filterRules';
import { ruleTableStyles } from './style';
import { useUpdateDocumentRule } from './useUpdateDocumentRule';

interface DocumentRuleRowProps {
  agentId: string;
  audienceOptions: { label: string; value: AgentDocumentAudience }[];
  canEdit: boolean;
  document: AgentDocumentListItem;
  modeOptions: { label: string; value: LoadMode }[];
}

const DocumentRuleRow = memo<DocumentRuleRowProps>(
  ({ agentId, audienceOptions, canEdit, document, modeOptions }) => {
    const { t } = useTranslation('setting');
    const { saving, update } = useUpdateDocumentRule(agentId, document);

    const mode = saving?.mode ?? document.policyLoad;
    const audience = saving?.audience ?? document.audience;
    const storedCap = document.maxTokens || null;
    const [cap, setCap] = useState<number | null>(storedCap);
    useEffect(() => setCap(storedCap), [storedCap]);
    // A focused InputNumber keeps the text typed into it whatever `value` says, so showing the
    // stored cap again takes a new input.
    const [capInputKey, setCapInputKey] = useState(0);
    const restoreCap = () => {
      setCap(storedCap);
      setCapInputKey((key) => key + 1);
    };

    const disabled = !canEdit || !!saving;
    const title = document.title || document.filename;

    const saveCap = () => {
      const next = Math.max(0, Math.round(cap ?? 0));
      if (next !== (storedCap ?? 0)) void update({ maxTokens: next }, restoreCap);
    };

    return (
      <div {...stylex.props(ruleTableStyles.grid, ruleTableStyles.row)}>
        <Flexbox horizontal align={'center'} gap={8} {...stylex.props(ruleTableStyles.title)}>
          <Icon
            color={cssVar.colorTextTertiary}
            icon={document.category === 'web' ? GlobeIcon : FileTextIcon}
            size={ICON_SIZE.sm}
          />
          <WorkspaceLink
            style={{ color: 'inherit', minWidth: 0 }}
            to={buildAgentDocumentPath(agentId, document.documentId)}
          >
            <Text ellipsis={{ tooltip: title }}>{title}</Text>
          </WorkspaceLink>
        </Flexbox>
        <Select
          aria-label={t('settingAgent.documentRules.column.mode')}
          disabled={disabled}
          options={modeOptions}
          size={'small'}
          value={mode}
          variant={'filled'}
          onChange={(value) => void update({ mode: value as LoadMode })}
        />
        <Select
          aria-label={t('settingAgent.documentRules.column.audience')}
          disabled={disabled}
          options={audienceOptions}
          size={'small'}
          value={audience}
          variant={'filled'}
          onChange={(value) => void update({ audience: value as AgentDocumentAudience })}
        />
        {mode === 'always' ? (
          <Flexbox horizontal align={'center'} gap={8}>
            <span {...stylex.props(ruleTableStyles.narrowLabel)}>
              {t('settingAgent.documentRules.column.maxTokens')}
            </span>
            <InputNumber
              aria-label={t('settingAgent.documentRules.column.maxTokens')}
              controls={false}
              disabled={disabled}
              key={capInputKey}
              min={0}
              placeholder={t('settingAgent.documentRules.maxTokens.unlimited')}
              size={'small'}
              style={{ width: '100%' }}
              value={cap}
              variant={'filled'}
              onBlur={saveCap}
              onChange={(value) => setCap(value === null ? null : Number(value))}
              onPressEnter={saveCap}
            />
          </Flexbox>
        ) : (
          <Text fontSize={12} type={'secondary'} {...stylex.props(ruleTableStyles.wideOnly)}>
            {t('settingAgent.documentRules.maxTokens.notApplicable')}
          </Text>
        )}
      </div>
    );
  },
);

DocumentRuleRow.displayName = 'DocumentRuleRow';

export default DocumentRuleRow;

'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { ActionIcon } from '@lobehub/ui';
import { PanelRightOpen } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';

import type { CreatePlanParams, CreatePlanState } from '../../../types';

export type CreatePlanRenderProps = Pick<
  BuiltinRenderProps<CreatePlanParams, CreatePlanState>,
  'pluginState'
>;

/** What the plan says. Its goal is in the title row; the plan itself is a document. */
const CreatePlan = memo<CreatePlanRenderProps>(({ pluginState }) => {
  const { t } = useTranslation('plugin');
  const openDocument = useChatStore((s) => s.openDocument);
  const plan = pluginState?.plan;

  if (!plan) return null;

  return (
    <ToolResult>
      <ToolResultText
        label={t('builtins.lobe-agent.plan.content')}
        action={
          <ActionIcon
            icon={PanelRightOpen}
            size={'small'}
            title={t('builtins.lobe-agent.plan.open')}
            onClick={() => openDocument(plan.id)}
          />
        }
      >
        {[plan.description, plan.context].filter(Boolean).join('\n\n') || plan.goal}
      </ToolResultText>
    </ToolResult>
  );
});

CreatePlan.displayName = 'CreatePlan';

export default CreatePlan;

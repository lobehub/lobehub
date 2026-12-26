'use client';

import { InspectorRow, type InspectorRowProps } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type {
  AddWidgetToDashboardState,
  CreateDashboardState,
  DashboardApiNameType,
  DryRunWidgetState,
  GetWidgetRunsState,
  ListWidgetPresetsState,
  RequestPublishState,
  UpdateDashboardState,
  WidgetDraftState,
} from '../../types';
import { DashboardApiName, DashboardIdentifier } from '../../types';

type Props = BuiltinInspectorProps<Record<string, any>, any>;

type Slots = Pick<InspectorRowProps, 'error' | 'meta' | 'subject'>;

/** What each call acts on and what came of it, from args or the result. */
const useSlots = (apiName: DashboardApiNameType, props: Props): Slots => {
  const { t } = useTranslation('dashboard');
  const { t: tPlugin } = useTranslation('plugin');
  const args = { ...props.partialArgs, ...props.args };

  switch (apiName) {
    case DashboardApiName.createDashboard: {
      const state = props.pluginState as CreateDashboardState | undefined;
      return { subject: state?.title ?? args.title };
    }
    case DashboardApiName.listWidgetPresets: {
      const state = props.pluginState as ListWidgetPresetsState | undefined;
      return {
        meta: state && tPlugin('builtins.inspector.items', { count: state.presets.length }),
      };
    }
    case DashboardApiName.createWidgetDraft:
    case DashboardApiName.updateWidgetDraft: {
      const state = props.pluginState as WidgetDraftState | undefined;
      return { meta: state && `v${state.version}`, subject: args.title ?? args.presetId };
    }
    case DashboardApiName.dryRunWidget: {
      const state = props.pluginState as DryRunWidgetState | undefined;
      if (!state) return {};
      const label = t(`run.status.${state.status}`);
      if (['partial', 'running', 'succeeded'].includes(state.status)) return { meta: label };
      return { error: state.error?.code ?? label };
    }
    case DashboardApiName.requestPublish: {
      const state = props.pluginState as RequestPublishState | undefined;
      return { meta: state && t('chat.preview.live', { version: state.version }) };
    }
    case DashboardApiName.addWidgetToDashboard: {
      const state = props.pluginState as AddWidgetToDashboardState | undefined;
      return { subject: state?.dashboardTitle ?? args.newDashboardTitle };
    }
    case DashboardApiName.updateDashboard: {
      const state = props.pluginState as UpdateDashboardState | undefined;
      return { subject: state?.title ?? args.title };
    }
    case DashboardApiName.getWidgetRuns: {
      const state = props.pluginState as GetWidgetRunsState | undefined;
      return { meta: state && tPlugin('builtins.inspector.items', { count: state.runs.length }) };
    }
    default: {
      return {};
    }
  }
};

const createInspector = (apiName: DashboardApiNameType) => {
  const Inspector = memo<Props>((props) => {
    const { t } = useTranslation('plugin');
    const slots = useSlots(apiName, props);

    return (
      <InspectorRow
        {...slots}
        active={props.isArgumentsStreaming || props.isLoading}
        title={t(`builtins.${DashboardIdentifier}.apiName.${apiName}`)}
      />
    );
  });
  Inspector.displayName = `Dashboard${apiName}Inspector`;
  return Inspector as unknown as BuiltinInspector;
};

export const DashboardInspectors: Record<string, BuiltinInspector> = Object.fromEntries(
  Object.values(DashboardApiName).map((apiName) => [apiName, createInspector(apiName)]),
);

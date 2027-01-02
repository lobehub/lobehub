'use client';

import { useAgentStore } from '@/store/agent';

import ConfigDirRow from './ConfigDirRow';
import EnvVarsRow from './EnvVarsRow';
import { CONFIG_DIR_SPECS } from './runtimeEnv';
import type { HeteroRuntimeConfig } from './useHeteroRuntimeConfig';

export { useHeteroRuntimeConfig } from './useHeteroRuntimeConfig';

interface HeteroRuntimeRowsProps {
  agentId: string;
  canEdit: boolean;
  config: HeteroRuntimeConfig;
  /** Whether another settings row comes before these. */
  divider?: boolean;
}

/** The settings rows for what a CLI agent is started with, for a `Form` group. */
const HeteroRuntimeRows = ({ agentId, canEdit, config, divider }: HeteroRuntimeRowsProps) => {
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  const { isCodingPlan, isShared, provider } = config;
  const configDirSpec = CONFIG_DIR_SPECS[provider.type];

  const updateEnv = async (env: Record<string, string>) => {
    if (!canEdit) return;
    // Saving merges into the stored config, so a removed variable has to be named.
    const removed = Object.keys(provider.env ?? {}).filter((key) => !Object.hasOwn(env, key));
    await updateAgentConfigById(agentId, {
      agencyConfig: {
        heterogeneousProvider: {
          ...provider,
          env: { ...env, ...Object.fromEntries(removed.map((key) => [key, undefined])) },
        },
      },
    });
  };

  return (
    <>
      {configDirSpec && (
        <ConfigDirRow
          canEdit={canEdit}
          divider={divider}
          isCodingPlan={isCodingPlan}
          provider={provider}
          spec={configDirSpec}
          onEnvChange={updateEnv}
        />
      )}
      <EnvVarsRow
        canEdit={canEdit}
        divider={divider || !!configDirSpec}
        isCodingPlan={isCodingPlan}
        isShared={isShared}
        provider={provider}
        onEnvChange={updateEnv}
      />
    </>
  );
};

export default HeteroRuntimeRows;

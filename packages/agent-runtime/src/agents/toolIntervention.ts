import type {
  DynamicInterventionResolver,
  ExtendedHumanInterventionConfig,
  GlobalInterventionAuditConfig,
  UserInterventionConfig,
} from '@lobechat/types';

import { createDefaultGlobalAudits } from '../audit';
import { InterventionChecker } from '../core/InterventionChecker';

export const unavailableIntervention = {
  blockedContent:
    'This run cannot wait for user interaction. Continue in a user-facing conversation to answer questions or approve tools.',
  blockedReason: 'human_intervention_unavailable',
} as const;

interface InterventionInput {
  apiName: string;
  arguments: string;
  config?: ExtendedHumanInterventionConfig;
  dynamicInterventionAudits?: Record<string, DynamicInterventionResolver>;
  globalInterventionAudits?: GlobalInterventionAuditConfig[];
  identifier: string;
  known: boolean;
  metadata: Record<string, unknown>;
  userConfig: UserInterventionConfig;
}

/** Both the in-process agent and host must decide on the actual arguments.
 * A global audit cannot be bypassed by a weaker tool rule or a remembered choice. */
export async function checkToolIntervention({
  identifier,
  apiName,
  arguments: args,
  known,
  config,
  metadata,
  userConfig: { approvalMode, allowList = [] },
  dynamicInterventionAudits,
  globalInterventionAudits = createDefaultGlobalAudits(),
}: InterventionInput) {
  let toolArgs: Record<string, unknown> = {};
  try {
    toolArgs = JSON.parse(args || '{}');
  } catch {
    // Malformed arguments are rejected separately by the execution gate.
  }

  let globalRequired = false;
  let globalAlways = false;
  for (const audit of globalInterventionAudits) {
    if (!(await audit.resolver(toolArgs, metadata))) continue;
    const policy = audit.policy ?? 'always';
    if (policy === 'always') globalAlways = true;
    if (policy === 'required') globalRequired = true;
  }
  if (globalAlways) return true;

  const dynamic =
    config && typeof config === 'object' && 'dynamic' in config ? config.dynamic : undefined;
  const policy = dynamic
    ? (await dynamicInterventionAudits?.[dynamic.type]?.(toolArgs, metadata))
      ? (dynamic.policy ?? 'always')
      : (dynamic.default ?? 'never')
    : InterventionChecker.shouldIntervene({
        config: typeof config === 'string' || Array.isArray(config) ? config : undefined,
        // The global audits already checked the run's security rules above.
        securityBlacklist: [],
        toolArgs,
      });
  if (policy === 'always') return true;
  if (globalRequired) return approvalMode !== 'auto-run';
  if (approvalMode === 'headless' || approvalMode === 'auto-run') return false;
  if (dynamic && policy === 'never') return false;
  if (!known) return true;
  if (allowList.includes(InterventionChecker.generateToolKey(identifier, apiName))) return false;
  return approvalMode === 'allow-list' || policy !== 'never';
}

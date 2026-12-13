import { ACTIVATE_TOOLS_AUDIT, activateToolsAudit } from '@lobechat/builtin-tool-activator';
import {
  AGENT_ACCOUNT_OUTBOUND_AUDIT,
  agentAccountOutboundAudit,
} from '@lobechat/builtin-tool-agent-account';
import { CLOUD_SANDBOX_DELETE_AUDIT, deleteFilesAudit } from '@lobechat/builtin-tool-cloud-sandbox';
import { createDryRunAudit, DASHBOARD_DRY_RUN_AUDIT } from '@lobechat/builtin-tool-dashboard';
import {
  createPathScopeAudit,
  createWritePathScopeAudit,
  WRITE_PATH_SCOPE_AUDIT,
} from '@lobechat/builtin-tool-local-system';
import { isDesktop } from '@lobechat/const';

import { dashboardService } from '@/services/dashboard';
import { localFileService } from '@/services/electron/localFileService';
import { getUserStoreState } from '@/store/user/store';

const areAllPathsSafe = async ({
  paths,
  resolveAgainstScope,
}: {
  paths: string[];
  resolveAgainstScope: string;
}) => {
  if (!isDesktop) return false;

  const result = await localFileService.auditSafePaths({ paths, resolveAgainstScope });
  return result.allSafe;
};

/**
 * Dynamic intervention audits for runs driven by this client: each reads what
 * the call would touch through the client's own services and the signed-in
 * user's settings.
 */
export const clientInterventionAudits = {
  [DASHBOARD_DRY_RUN_AUDIT]: createDryRunAudit({
    loadGrants: () => getUserStoreState().settings.tool?.widgetDryRunGrants,
    loadVersion: (widgetId, versionId) => dashboardService.getVersion(widgetId, versionId),
  }),
  [ACTIVATE_TOOLS_AUDIT]: activateToolsAudit,
  [AGENT_ACCOUNT_OUTBOUND_AUDIT]: agentAccountOutboundAudit,
  // Without it a client-driven run falls back to the manifest's `never` and
  // a permanent delete would run unasked.
  [CLOUD_SANDBOX_DELETE_AUDIT]: deleteFilesAudit,
  pathScopeAudit: createPathScopeAudit({ areAllPathsSafe }),
  // Writes also ask before touching files other programs later run on their own.
  [WRITE_PATH_SCOPE_AUDIT]: createWritePathScopeAudit({ areAllPathsSafe }),
};

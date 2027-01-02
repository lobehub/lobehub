#!/usr/bin/env node
/**
 * The Go agent engine (`go/internal/agentruntime`, and what it uses in `go/pkg`) does again what the engine in TypeScript does. This fails when a
 * pull request changes code Go has a copy of without Go, and PR_BODY gives no reason. It only looks
 * at the names of the files.
 *
 * Usage: node .github/scripts/go-engine-changes.mjs
 * Reads the merge commit of the pull request, whose first parent is the target branch, and
 * PR_TITLE, PR_BRANCH, PR_AUTHOR and PR_AUTHOR_TYPE.
 *
 * Node builtins only: runs before dependencies are installed.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { EMPTY_VALUES, GO_ENGINE_FIELD, isAutomated, stripComments } = createRequire(
  import.meta.url,
)('./pr-admission-check.cjs');

/** The engine in Go, and what compares the two. */
export const GO_ENGINE = [
  'go/internal/agentruntime/',
  'go/internal/parity/',
  'go/pkg/agentruntime/',
  'go/pkg/contextengine/',
  'go/pkg/conversationflow/',
  'go/pkg/js/',
  'go/pkg/modelbank/',
  'go/pkg/modelruntime/',
  'go/pkg/sharp/',
  'go/pkg/tokenestimator/',
  'go/scripts/',
];

/**
 * What Go has a copy of: how requests are built, how answers are read, how a run goes on. The cards
 * of models are copied by `go/scripts/export-data.sh`.
 */
export const COPIED = [
  'apps/server/src/modules/AgentRuntime/',
  'apps/server/src/modules/Mecha/',
  'apps/server/src/modules/ModelRuntime/inlineImageNormalizer.ts',
  'apps/server/src/router-hono/agent/handlers/deviceToolCompletion.ts',
  'apps/server/src/routers/lambda/_helpers/conversationResourceGuard.ts',
  'apps/server/src/routers/lambda/_helpers/workspaceAgentGuard.ts',
  'apps/server/src/services/agentDocuments/revokedReads.ts',
  'apps/server/src/services/agentRuntime/',
  'apps/server/src/services/contextReplay/index.ts',
  'apps/server/src/services/contextReplay/legacySources.ts',
  'apps/server/src/services/contextReplay/toolDispatch.ts',
  'apps/server/src/services/deviceGateway/authorizedToolCall.ts',
  'apps/server/src/services/deviceGateway/dispatchAuthorization.ts',
  'apps/server/src/services/deviceGateway/visitorRoute.ts',
  'apps/server/src/services/oauthDeviceFlow/refresh.ts',
  'apps/server/src/services/resourcePermission/index.ts',
  'apps/server/src/services/toolExecution/builtin.ts',
  'apps/server/src/services/toolExecution/errorClassification.ts',
  'apps/server/src/services/toolExecution/index.ts',
  'apps/server/src/services/toolExecution/preprocessLhCommand.ts',
  'apps/server/src/services/toolExecution/serverRuntimes/agentFileDiscovery.ts',
  'apps/server/src/services/toolExecution/serverRuntimes/auv.ts',
  'apps/server/src/services/toolExecution/serverRuntimes/browser.ts',
  'apps/server/src/services/toolExecution/serverRuntimes/deviceImageRead.ts',
  'apps/server/src/services/toolExecution/serverRuntimes/localSystem.ts',
  'apps/server/src/services/toolExecution/serverRuntimes/noActiveDevice.ts',
  'apps/server/src/services/toolExecution/serverRuntimes/resolveWorkspaceScope.ts',
  'apps/server/src/services/toolExecution/serverRuntimes/unboundedSearch.ts',
  'apps/server/src/services/toolExecution/serverRuntimes/withoutDeviceReplay.ts',
  'apps/server/src/services/workspacePermission/index.ts',
  'packages/agent-runtime/',
  'packages/agent-templates/src/loadRuleRegexp.ts',
  'packages/builtin-tool-activator/src/interventionAudit.ts',
  'packages/builtin-tool-agent-email/src/outboundAudit.ts',
  'packages/builtin-tool-auv/src/commands.ts',
  'packages/builtin-tool-auv/src/repeatSignal.ts',
  'packages/builtin-tool-cloud-sandbox/src/interventionAudit.ts',
  'packages/builtin-tool-dashboard/src/interventionAudit.ts',
  'packages/builtin-tool-local-system/',
  'packages/builtin-tools/src/dynamicInterventionAudits.ts',
  'packages/business-server/src/agent-share/gate.ts',
  'packages/const/src/rbac.ts',
  'packages/context-engine/',
  'packages/conversation-flow/',
  'packages/database/src/models/agentDocuments/agentDocument/context.ts',
  'packages/database/src/models/agentDocuments/agentDocument/queries.ts',
  'packages/database/src/models/agentDocuments/agentDocument/utils.ts',
  'packages/database/src/models/agentDocuments/policy/permission.ts',
  'packages/database/src/models/file.ts',
  'packages/database/src/models/goal.ts',
  'packages/database/src/models/knowledgeBase.ts',
  'packages/database/src/models/project/index.ts',
  'packages/database/src/models/rbac.ts',
  'packages/database/src/models/resourcePermission.ts',
  'packages/database/src/models/task/context.ts',
  'packages/database/src/models/task/rows.ts',
  'packages/database/src/models/topic/context.ts',
  'packages/database/src/models/topic/find.ts',
  'packages/database/src/models/topicUsage.ts',
  'packages/database/src/models/userMemory/activity.ts',
  'packages/database/src/models/userMemory/context.ts',
  'packages/database/src/models/userMemory/identity.ts',
  'packages/database/src/models/userMemory/persona.ts',
  'packages/database/src/models/userMemory/preference.ts',
  'packages/database/src/models/userMemory/where.ts',
  'packages/database/src/repositories/compression/',
  'packages/database/src/schemas/resourcePermission.ts',
  'packages/database/src/utils/documentVisibility.ts',
  'packages/database/src/utils/fileVisibility.ts',
  'packages/database/src/utils/memoryVisibility.ts',
  'packages/database/src/utils/shareVisitor.ts',
  'packages/database/src/utils/softDelete.ts',
  'packages/database/src/utils/uuid.ts',
  'packages/database/src/utils/workspace.ts',
  'packages/device-gateway-client/src/deviceTransportError.ts',
  'packages/device-gateway-client/src/http.ts',
  'packages/heterogeneous-agents/src/errors/',
  'packages/mecha/',
  'packages/model-bank/src/aiModels/',
  'packages/model-bank/src/modelProviders/',
  'packages/model-runtime/',
  'packages/prompts/',
  'packages/ssrf-safe-fetch/',
  'packages/token-estimator/',
  'packages/tool-runtime/src/commandFileTargets.ts',
  'packages/tool-runtime/src/pathScope.ts',
  'packages/tool-runtime/src/shellBackgroundTask.ts',
  'packages/types/src/agent/pluginConfig.ts',
  'packages/types/src/document/access.ts',
  'packages/types/src/files/upload.ts',
  'packages/types/src/tool/repeatSignal.ts',
  'packages/utils/src/checkToolArguments.ts',
  'packages/utils/src/detectTruncatedJSON.ts',
  'packages/utils/src/imageMimeType.ts',
  'packages/utils/src/pricing.ts',
  'packages/utils/src/shellCommandParsing.ts',
  'packages/utils/src/stableJsonDigest.ts',
  'packages/utils/src/toolCallIdIssue.ts',
  'src/libs/mcp/connectorPermissionCheck.ts',
  'src/utils/rbac.ts',
];

const TEST =
  /(?:\.(?:test|spec)\.[cm]?[jt]sx?$|_test\.go$|\/__tests__\/|\/__snapshots__\/|\/__fixtures__\/)/;
const PROSE = /\.mdx?$/;

export const isIn = (places) => (file) => places.some((place) => file.startsWith(place));
export const isCode = (file) => !TEST.test(file) && !PROSE.test(file);

/** Why the other side needs no change, or undefined. */
export const readReason = (body, field = GO_ENGINE_FIELD) => {
  for (const [, text] of stripComments(body ?? '').matchAll(field)) {
    const reason = text
      .replaceAll(/[*_`]/g, '')
      .trim()
      .replace(/^not needed[\s,.:;-]*/i, '');
    if (!EMPTY_VALUES.has(reason.toLowerCase())) return reason;
  }
};

/** The files of `copied` that changed without the code in `engine`, unless the description says why. */
export const findUnfollowed = (files, body, { copied = COPIED, engine = GO_ENGINE } = {}) => {
  if (files.some((file) => isIn(engine)(file) && !PROSE.test(file))) return [];
  const changed = files.filter((file) => isCode(file) && isIn(copied)(file));
  return changed.length > 0 && !readReason(body) ? changed : [];
};

/**
 * Releases, syncs between the branches and pull requests of bots bring what was checked before.
 * Drafts and those of the team are checked like all others.
 */
export const isSkipped = ({ author, authorType, branch, title }) =>
  isAutomated({ head: { ref: branch }, title, user: { login: author, type: authorType } }) ||
  /^sync\/main-to-canary-/.test(branch ?? '');

/** What the pull request changes, from its merge commit. */
export const changedFiles = () =>
  // Without rename detection, a file that moved away is listed too.
  execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);

const main = () => {
  const { PR_AUTHOR, PR_AUTHOR_TYPE, PR_BRANCH, PR_TITLE } = process.env;
  const pr = {
    author: PR_AUTHOR,
    authorType: PR_AUTHOR_TYPE,
    branch: PR_BRANCH,
    title: PR_TITLE,
  };
  if (isSkipped(pr)) return console.log('Not checked: a release, a sync or a bot.');
  const unfollowed = findUnfollowed(changedFiles(), process.env.PR_BODY);
  if (unfollowed.length === 0) return console.log('Go follows, or does not have to.');
  console.log(
    `::error title=Go agent engine::${unfollowed.length} changed file(s) have a copy in Go, which did not change. ` +
      'Make the same change there, or add a line "- Go engine: <why it needs none>" to the description of the pull request.',
  );
  for (const file of unfollowed) console.log(`  ${file}`);
  process.exitCode = 1;
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

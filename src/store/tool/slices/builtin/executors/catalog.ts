import { agentBuilderExecutor } from '@lobechat/builtin-tool-agent-builder/executor';
import { agentManagementExecutor } from '@lobechat/builtin-tool-agent-management/executor';
import { auvExecutor } from '@lobechat/builtin-tool-auv/client/executor';
import { browserExecutor } from '@lobechat/builtin-tool-browser/client/executor';
import { calculatorExecutor } from '@lobechat/builtin-tool-calculator/executor';
import { cloudSandboxExecutor } from '@lobechat/builtin-tool-cloud-sandbox/executor';
import { credsExecutor } from '@lobechat/builtin-tool-creds/executor';
import { dashboardExecutor } from '@lobechat/builtin-tool-dashboard/client/executor';
import { goalExecutor } from '@lobechat/builtin-tool-goal/client/executor';
import { groupAgentBuilderExecutor } from '@lobechat/builtin-tool-group-agent-builder/executor';
import { groupManagementExecutor } from '@lobechat/builtin-tool-group-management/executor';
import { imageGenerationExecutor } from '@lobechat/builtin-tool-image-generation/executor';
import { knowledgeBaseExecutor } from '@lobechat/builtin-tool-knowledge-base/client/executor';
import { lobeAgentExecutor } from '@lobechat/builtin-tool-lobe-agent/client/executor';
import { memoryExecutor } from '@lobechat/builtin-tool-memory/executor';
import { phoneUseExecutor } from '@lobechat/builtin-tool-phone-use/client/executor';
import { taskExecutor } from '@lobechat/builtin-tool-task/client/executor';
import { videoGenerationExecutor } from '@lobechat/builtin-tool-video-generation/executor';

import type { IBuiltinToolExecutor } from '../types';
import { artboardHookExecutor } from './artboard';
import {
  ampExecutor,
  antigravityExecutor,
  claudeCodeExecutor,
  codeBuddyExecutor,
  codexExecutor,
  copilotExecutor,
  cursorExecutor,
  devinExecutor,
  droidExecutor,
  grokBuildExecutor,
  kimiCodeExecutor,
  openCodeExecutor,
  piExecutor,
  qoderExecutor,
  traeExecutor,
} from './heteroCli';
import { a2uiExecutor } from './lobe-a2ui';
import { activatorExecutor } from './lobe-activator';
import { agentDocumentsExecutor } from './lobe-agent-documents';
import { attachmentsExecutor } from './lobe-attachments';
import { canvasExecutor } from './lobe-canvas';
import { messageExecutor } from './lobe-message';
import { notebookExecutor } from './lobe-notebook';
import { skillStoreExecutor } from './lobe-skill-store';
import { skillsExecutor } from './lobe-skills';
import { userInteractionExecutor } from './lobe-user-interaction';
import { webBrowsing } from './lobe-web-browsing';
import { localSystemExecutorWithGitEffects } from './localSystem';
import { pageAgentHookExecutor, withPageEditHooks } from './pageEdits';

export const builtinToolExecutors = [
  // Hook-only executors for heterogeneous CLI agents —
  // observe their shell tool results via `onAfterCall` (never invoked).
  ampExecutor,
  antigravityExecutor,
  claudeCodeExecutor,
  codeBuddyExecutor,
  codexExecutor,
  copilotExecutor,
  cursorExecutor,
  droidExecutor,
  devinExecutor,
  grokBuildExecutor,
  kimiCodeExecutor,
  openCodeExecutor,
  piExecutor,
  qoderExecutor,
  traeExecutor,
  agentBuilderExecutor,
  artboardHookExecutor,
  agentDocumentsExecutor,
  agentManagementExecutor,
  attachmentsExecutor,
  auvExecutor,
  phoneUseExecutor,
  a2uiExecutor,
  calculatorExecutor,
  canvasExecutor,
  withPageEditHooks(cloudSandboxExecutor),
  credsExecutor,
  groupAgentBuilderExecutor,
  groupManagementExecutor,
  goalExecutor,
  imageGenerationExecutor,
  knowledgeBaseExecutor,
  browserExecutor,
  localSystemExecutorWithGitEffects,
  memoryExecutor,
  messageExecutor,
  notebookExecutor,
  pageAgentHookExecutor,
  skillStoreExecutor,
  withPageEditHooks(skillsExecutor),
  taskExecutor,
  dashboardExecutor,
  videoGenerationExecutor,
  activatorExecutor,
  userInteractionExecutor,
  lobeAgentExecutor,
  webBrowsing,
] satisfies IBuiltinToolExecutor[];

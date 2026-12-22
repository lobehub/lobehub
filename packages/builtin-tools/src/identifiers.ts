import { A2uiManifest } from '@lobechat/builtin-tool-a2ui';
import { AcceptanceEvidenceManifest } from '@lobechat/builtin-tool-acceptance-evidence';
import { LobeActivatorManifest } from '@lobechat/builtin-tool-activator';
import { AgentBuilderManifest } from '@lobechat/builtin-tool-agent-builder';
import { AgentDocumentsManifest } from '@lobechat/builtin-tool-agent-documents';
import { AgentManagementManifest } from '@lobechat/builtin-tool-agent-management';
import {
  agentSignalFeedbackIntentManifest,
  agentSignalReflectionManifest,
  agentSignalReviewManifest,
  agentSignalSkillCuratorManifest,
  agentSignalSkillManagementManifest,
} from '@lobechat/builtin-tool-agent-signal';
import { ArtboardManifest } from '@lobechat/builtin-tool-artboard';
import { AttachmentsManifest } from '@lobechat/builtin-tool-attachments';
import { AuvManifest } from '@lobechat/builtin-tool-auv';
import { BrowserManifest } from '@lobechat/builtin-tool-browser';
import { CalculatorManifest } from '@lobechat/builtin-tool-calculator/manifest';
import { CanvasManifest } from '@lobechat/builtin-tool-canvas';
import { CloudSandboxManifest } from '@lobechat/builtin-tool-cloud-sandbox';
import { CredsManifest } from '@lobechat/builtin-tool-creds';
import { DashboardManifest } from '@lobechat/builtin-tool-dashboard';
import {
  GoalManifest,
  GoalReportManifest,
  GoalSupervisorManifest,
} from '@lobechat/builtin-tool-goal';
import { GroupAgentBuilderManifest } from '@lobechat/builtin-tool-group-agent-builder';
import { GroupManagementManifest } from '@lobechat/builtin-tool-group-management';
import { ImageGenerationManifest } from '@lobechat/builtin-tool-image-generation';
import { KnowledgeBaseManifest } from '@lobechat/builtin-tool-knowledge-base';
import { LobeAgentManifest } from '@lobechat/builtin-tool-lobe-agent';
import { LocalSystemManifest } from '@lobechat/builtin-tool-local-system';
import { McpEventsManifest } from '@lobechat/builtin-tool-mcp-events';
import { MemoryManifest } from '@lobechat/builtin-tool-memory';
import { NotebookManifest } from '@lobechat/builtin-tool-notebook';
import { PageAgentManifest } from '@lobechat/builtin-tool-page-agent';
import { ProjectManifest } from '@lobechat/builtin-tool-project';
import { selfFeedbackIntentManifest } from '@lobechat/builtin-tool-self-iteration';
import { SkillStoreManifest } from '@lobechat/builtin-tool-skill-store';
import { SkillsManifest } from '@lobechat/builtin-tool-skills';
import { SlidesManifest } from '@lobechat/builtin-tool-slides';
import { UserInteractionManifest } from '@lobechat/builtin-tool-user-interaction';
import { VerifyToolManifest } from '@lobechat/builtin-tool-verify';
import { VideoGenerationManifest } from '@lobechat/builtin-tool-video-generation';
import { WebBrowsingManifest } from '@lobechat/builtin-tool-web-browsing';
import { WebhookDeliveryManifest, WebhookManifest } from '@lobechat/builtin-tool-webhook';
import { WorkManifest } from '@lobechat/builtin-tool-work';
import { businessBuiltinTools } from '@lobechat/business-builtin-tools';

export const builtinToolIdentifiers: string[] = [
  McpEventsManifest.identifier,
  WebhookManifest.identifier,
  WebhookDeliveryManifest.identifier,
  WorkManifest.identifier,
  ...businessBuiltinTools.map((tool) => tool.identifier),
  A2uiManifest.identifier,
  AcceptanceEvidenceManifest.identifier,
  AgentBuilderManifest.identifier,
  AgentDocumentsManifest.identifier,
  AgentManagementManifest.identifier,
  ArtboardManifest.identifier,
  ProjectManifest.identifier,
  AttachmentsManifest.identifier,
  AuvManifest.identifier,
  CalculatorManifest.identifier,
  CanvasManifest.identifier,
  CloudSandboxManifest.identifier,
  CredsManifest.identifier,
  DashboardManifest.identifier,
  GroupAgentBuilderManifest.identifier,
  GroupManagementManifest.identifier,
  GoalManifest.identifier,
  GoalSupervisorManifest.identifier,
  GoalReportManifest.identifier,
  ImageGenerationManifest.identifier,
  VideoGenerationManifest.identifier,
  KnowledgeBaseManifest.identifier,
  BrowserManifest.identifier,
  LocalSystemManifest.identifier,
  MemoryManifest.identifier,
  NotebookManifest.identifier,
  PageAgentManifest.identifier,
  selfFeedbackIntentManifest.identifier,
  agentSignalReviewManifest.identifier,
  agentSignalReflectionManifest.identifier,
  agentSignalFeedbackIntentManifest.identifier,
  agentSignalSkillManagementManifest.identifier,
  agentSignalSkillCuratorManifest.identifier,
  SkillsManifest.identifier,
  SlidesManifest.identifier,
  SkillStoreManifest.identifier,
  LobeActivatorManifest.identifier,
  WebBrowsingManifest.identifier,
  UserInteractionManifest.identifier,
  LobeAgentManifest.identifier,
  VerifyToolManifest.identifier,
];

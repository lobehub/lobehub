import AgentGroupsRoutes from './agent-groups.route';
import AgentInboxRoutes from './agent-inbox.route';
import AgentLabelsRoutes from './agent-labels.route';
import AgentsRoutes from './agents.route';
import AnthropicRoutes from './anthropic.route';
import ApiKeysRoutes from './api-keys.route';
import ArtifactsRoutes from './artifacts.route';
import AudioRoutes from './audio.route';
import BotsRoutes from './bots.route';
import ChatRoutes from './chat.route';
import ChatGroupsRoutes from './chat-groups.route';
import ConnectorsRoutes from './connectors.route';
import DocumentsRoutes from './documents.route';
import CollaboratorRoutes from './collaborators.route';
import DashboardsRoutes from './dashboards.route';
import DeviceRoutes from './devices.route';
import DocumentsRoutes from './documents.route';
import EvalRoutes from './eval.route';
import ExportsRoutes from './exports.route';
import FileRoutes from './files.route';
import GenerationsRoutes from './generations.route';
import GoalsRoutes from './goals.route';
import ImRoutes from './im.route';
import ImagesRoutes from './images.route';
import ImportsRoutes from './imports.route';
import KnowledgeBasesRoutes from './knowledge-bases.route';
import McpRoutes from './mcp.route';
import McpServersRoutes from './mcp-servers.route';
import MemoriesRoutes from './memories.route';
import MessageTranslationsRoutes from './message-translations.route';
import MessagesRoutes from './messages.route';
import ModelsRoutes from './models.route';
import NotebooksRoutes from './notebooks.route';
import NotificationsRoutes from './notifications.route';
import ObjectsRoutes from './objects.route';
import OAuthAppsRoutes from './oauth-apps.route';
import OpenAIRoutes from './openai.route';
import PermissionsRoutes from './permissions.route';
import { PluginsRoutes } from './plugins.route';
import ProjectsRoutes from './projects.route';
import ProvidersRoutes from './providers.route';
import PushTokenRoutes from './push-tokens.route';
import ResponsesRoutes from './responses.route';
import RolesRoutes from './roles.route';
import RunRoutes from './runs.route';
import SessionGroupsRoutes from './session-groups.route';
import ShareLinkRoutes from './share-links.route';
import SandboxRoutes from './sandboxes.route';
import AgentSignalsRoutes from './signals.route';
import SkillsRoutes from './skills.route';
import TaskTemplatesRoutes from './task-templates.route';
import TasksRoutes from './tasks.route';
import TextRoutes from './text.route';
import ToolsRoutes from './tools.route';
import TopicsRoutes from './topics.route';
import TrashRoutes from './trash.route';
import UsageRoutes from './usage.route';
import UsersRoutes from './users.route';
import VideosRoutes from './videos.route';
import TransferRequestRoutes from './transfer-requests.route';
import WorkspaceRoutes from './workspaces.route';
import WidgetsRoutes from './widgets.route';

export default {
  'agent-groups': AgentGroupsRoutes,
  'agent/inbox': AgentInboxRoutes,
  'agent-labels': AgentLabelsRoutes,
  'agents': AgentsRoutes,
  'anthropic': AnthropicRoutes,
  'api-keys': ApiKeysRoutes,
  'audio': AudioRoutes,
  'chat': ChatRoutes,
  'chat-groups': ChatGroupsRoutes,
  'documents': DocumentsRoutes,
  'eval': EvalRoutes,
  'exports': ExportsRoutes,
  'plugins': PluginsRoutes,
  'files': FileRoutes,
  'goals': GoalsRoutes,
  'im': ImRoutes,
  'imports': ImportsRoutes,
  'knowledge-bases': KnowledgeBasesRoutes,
  'mcp': McpRoutes,
  'mcp-servers': McpServersRoutes,
  'memories': MemoriesRoutes,
  'message-translations': MessageTranslationsRoutes,
  'messages': MessagesRoutes,
  'models': ModelsRoutes,
  'notifications': NotificationsRoutes,
  'oauth-apps': OAuthAppsRoutes,
  'openai': OpenAIRoutes,
  'permissions': PermissionsRoutes,
  'providers': ProvidersRoutes,
  'push-tokens': PushTokenRoutes,
  'responses': ResponsesRoutes,
  'roles': RolesRoutes,
  'runs': RunRoutes,
  'session-groups': SessionGroupsRoutes,
  'signals': AgentSignalsRoutes,
  'tasks': TasksRoutes,
  'topics': TopicsRoutes,
  'trash': TrashRoutes,
  'users': UsersRoutes,
  'usage': UsageRoutes,
  'generations': GenerationsRoutes,
  'images': ImagesRoutes,
  'videos': VideosRoutes,
  'text': TextRoutes,
  'objects': ObjectsRoutes,
  'task-templates': TaskTemplatesRoutes,
  'connectors': ConnectorsRoutes,
  'skills': SkillsRoutes,
  'tools': ToolsRoutes,
  'workspaces': WorkspaceRoutes,
  'transfer-requests': TransferRequestRoutes,
  'share-links': ShareLinkRoutes,
  // Last: its leading path parameter only matches `/{type}/{id}/collaborators…`.
  ':resourceType/:resourceId/collaborators': CollaboratorRoutes,
  'projects': ProjectsRoutes,
  'widgets': WidgetsRoutes,
  'dashboards': DashboardsRoutes,
  'artifacts': ArtifactsRoutes,
  'devices': DeviceRoutes,
  'sandboxes': SandboxRoutes,
  'documents': DocumentsRoutes,
  'notebooks': NotebooksRoutes,
  'bots': BotsRoutes,
};

export interface ChatMessage {
  content: string;
  id: string;
  role: 'user' | 'assistant';
}

export interface SelectedAgent {
  avatar: string;
  id: string;
  title: string;
}

export interface TopicPreviewTarget {
  agentAvatar?: string | null;
  agentBackground?: string | null;
  agentId?: string | null;
  agentName?: string | null;
  aroundMessageId?: string;
  groupId?: string | null;
  highlightQuery?: string;
  title: string;
  topicId: string;
}

export type ThemeMode = 'light' | 'dark' | 'system';

export type PageType = 'theme' | string;

export interface Context {
  name: string;
  subPath?: string;
  type: MenuContext;
}

export type MenuContext =
  | 'general'
  | 'agent'
  | 'group'
  | 'resource'
  | 'settings'
  | 'memory'
  | 'community'
  | 'page'
  | 'painting'
  | 'video';

export type ContextType = Extract<
  MenuContext,
  'agent' | 'group' | 'resource' | 'settings' | 'page' | 'painting' | 'video'
>;

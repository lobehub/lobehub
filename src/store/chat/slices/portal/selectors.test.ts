import { type UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { type ChatStoreState } from '@/store/chat';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';

import { createLocalFileScopeKey, createLocalFileTabId } from './helpers';
import { PortalViewType } from './initialState';
import { chatPortalSelectors } from './selectors';

const localFileTabId = ({
  deviceId,
  filePath,
  workingDirectory,
}: {
  deviceId?: string;
  filePath: string;
  workingDirectory: string;
}) => createLocalFileTabId({ deviceId, filePath, workingDirectory });

const createTopicState = (
  activeTopicId: string,
  workingDirectoriesByTopic: Record<string, string>,
) => ({
  activeTopicId,
  topicDataMap: {
    [topicMapKey({ agentId: 'test-id' })]: {
      currentPage: 1,
      hasMore: false,
      items: Object.entries(workingDirectoriesByTopic).map(([id, workingDirectory]) => ({
        id,
        metadata: { workingDirectory },
      })),
      pageSize: 20,
      total: Object.keys(workingDirectoriesByTopic).length,
    },
  },
});

describe('chatDockSelectors', () => {
  const createState = (overrides?: Partial<ChatStoreState>) => {
    const state = {
      showPortal: false,
      portalToolMessage: undefined,
      portalStack: [],
      dbMessagesMap: {},
      activeAgentId: 'test-id',
      activeTopicId: undefined,
      ...overrides,
    } as ChatStoreState;

    return state;
  };

  describe('currentView', () => {
    it('should return null when stack is empty', () => {
      expect(chatPortalSelectors.currentView(createState())).toBeNull();
    });

    it('should return the top view from stack', () => {
      const state = createState({
        portalStack: [
          { type: PortalViewType.Notebook },
          { type: PortalViewType.Document, documentId: 'doc-1' },
        ],
      });
      expect(chatPortalSelectors.currentView(state)).toEqual({
        type: PortalViewType.Document,
        documentId: 'doc-1',
      });
    });
  });

  describe('currentViewType', () => {
    it('should return null when stack is empty', () => {
      expect(chatPortalSelectors.currentViewType(createState())).toBeNull();
    });

    it('should return the type of top view', () => {
      const state = createState({
        portalStack: [{ type: PortalViewType.Notebook }],
      });
      expect(chatPortalSelectors.currentViewType(state)).toBe(PortalViewType.Notebook);
    });
  });

  describe('agent detail', () => {
    it('should expose the active agent detail id', () => {
      const state = createState({
        portalStack: [{ agentId: 'agt_1', type: PortalViewType.AgentDetail }],
      });

      expect(chatPortalSelectors.showAgentDetail(state)).toBe(true);
      expect(chatPortalSelectors.agentDetailId(state)).toBe('agt_1');
    });
  });

  describe('topic comments', () => {
    it('extracts list and thread view data only from the active view', () => {
      const listState = createState({
        portalStack: [
          {
            messageId: 'message-1',
            topicId: 'topic-1',
            type: PortalViewType.TopicComments,
          },
        ],
      });

      expect(chatPortalSelectors.topicCommentsView(listState)).toEqual({
        messageId: 'message-1',
        topicId: 'topic-1',
        type: PortalViewType.TopicComments,
      });
      expect(chatPortalSelectors.topicCommentThreadView(listState)).toBeNull();

      const threadState = createState({
        portalStack: [
          {
            rootCommentId: 'comment-1',
            topicId: 'topic-1',
            type: PortalViewType.TopicCommentThread,
          },
        ],
      });
      expect(chatPortalSelectors.topicCommentThreadView(threadState)).toEqual({
        rootCommentId: 'comment-1',
        topicId: 'topic-1',
        type: PortalViewType.TopicCommentThread,
      });
      expect(chatPortalSelectors.topicCommentsView(threadState)).toBeNull();
    });

    it('keeps comment views out of the standalone desktop portal', () => {
      const listState = createState({
        portalStack: [
          {
            topicId: 'topic-1',
            type: PortalViewType.TopicComments,
          },
        ],
        showPortal: true,
      });
      const threadState = createState({
        portalStack: [
          {
            rootCommentId: 'comment-1',
            topicId: 'topic-1',
            type: PortalViewType.TopicCommentThread,
          },
        ],
        showPortal: true,
      });

      expect(chatPortalSelectors.showTopicComments(listState)).toBe(true);
      expect(chatPortalSelectors.showStandalonePortal(listState)).toBe(false);
      expect(chatPortalSelectors.showTopicComments(threadState)).toBe(true);
      expect(chatPortalSelectors.showStandalonePortal(threadState)).toBe(false);
      expect(
        chatPortalSelectors.showStandalonePortal(
          createState({
            portalStack: [{ type: PortalViewType.Notebook }],
            showPortal: true,
          }),
        ),
      ).toBe(true);
    });
  });

  describe('canGoBack', () => {
    it('should return false when stack has 0 or 1 views', () => {
      expect(chatPortalSelectors.canGoBack(createState())).toBe(false);
      expect(
        chatPortalSelectors.canGoBack(
          createState({ portalStack: [{ type: PortalViewType.Notebook }] }),
        ),
      ).toBe(false);
    });

    it('should return true when stack has more than 1 view', () => {
      const state = createState({
        portalStack: [
          { type: PortalViewType.Notebook },
          { type: PortalViewType.Document, documentId: 'doc-1' },
        ],
      });
      expect(chatPortalSelectors.canGoBack(state)).toBe(true);
    });
  });

  describe('showArtifactUI', () => {
    it('should return false when current view is not Artifact', () => {
      expect(chatPortalSelectors.showArtifactUI(createState())).toBe(false);
      expect(
        chatPortalSelectors.showArtifactUI(
          createState({ portalStack: [{ type: PortalViewType.Notebook }] }),
        ),
      ).toBe(false);
    });

    it('should return true when current view is Artifact', () => {
      const state = createState({
        portalStack: [
          {
            type: PortalViewType.Artifact,
            artifact: { id: 'test', title: 'Test', type: 'text' },
          },
        ],
      });
      expect(chatPortalSelectors.showArtifactUI(state)).toBe(true);
    });
  });

  describe('showDock', () => {
    it('should return the showDock state', () => {
      expect(chatPortalSelectors.showPortal(createState({ showPortal: true }))).toBe(true);
      expect(chatPortalSelectors.showPortal(createState({ showPortal: false }))).toBe(false);
    });
  });

  describe('toolUIMessageId', () => {
    it('should return undefined when no ToolUI view on stack', () => {
      expect(chatPortalSelectors.toolMessageId(createState())).toBeUndefined();
    });

    it('should return the messageId when ToolUI view is on stack', () => {
      const state = createState({
        portalStack: [{ type: PortalViewType.ToolUI, messageId: 'test-id', identifier: 'test' }],
      });
      expect(chatPortalSelectors.toolMessageId(state)).toBe('test-id');
    });
  });

  describe('isMessageToolUIOpen', () => {
    it('should return false when id does not match or showDock is false', () => {
      const state = createState({
        portalStack: [{ type: PortalViewType.ToolUI, messageId: 'test-id', identifier: 'test' }],
        showPortal: false,
      });
      expect(chatPortalSelectors.isPluginUIOpen('test-id')(state)).toBe(false);
      expect(chatPortalSelectors.isPluginUIOpen('other-id')(state)).toBe(false);
    });

    it('should return true when id matches and showDock is true', () => {
      const state = createState({
        portalStack: [{ type: PortalViewType.ToolUI, messageId: 'test-id', identifier: 'test' }],
        showPortal: true,
      });
      expect(chatPortalSelectors.isPluginUIOpen('test-id')(state)).toBe(true);
    });
  });

  describe('showToolUI', () => {
    it('should return false when no ToolUI view on stack', () => {
      expect(chatPortalSelectors.showPluginUI(createState())).toBe(false);
    });

    it('should return true when ToolUI view is on stack', () => {
      const state = createState({
        portalStack: [{ type: PortalViewType.ToolUI, messageId: 'test-id', identifier: 'test' }],
      });
      expect(chatPortalSelectors.showPluginUI(state)).toBe(true);
    });
  });

  describe('toolUIIdentifier', () => {
    it('should return undefined when no ToolUI view on stack', () => {
      expect(chatPortalSelectors.toolUIIdentifier(createState())).toBeUndefined();
    });

    it('should return the identifier when ToolUI view is on stack', () => {
      const state = createState({
        portalStack: [{ type: PortalViewType.ToolUI, messageId: 'test-id', identifier: 'test' }],
      });
      expect(chatPortalSelectors.toolUIIdentifier(state)).toBe('test');
    });
  });

  describe('showFilePreview', () => {
    it('should return false when no FilePreview view on stack', () => {
      expect(chatPortalSelectors.showFilePreview(createState())).toBe(false);
    });

    it('should return true when FilePreview view is on stack', () => {
      const state = createState({
        portalStack: [
          { type: PortalViewType.FilePreview, file: { fileId: 'file-id', chunkText: 'chunk' } },
        ],
      });
      expect(chatPortalSelectors.showFilePreview(state)).toBe(true);
    });
  });

  describe('previewFileId', () => {
    it('should return undefined when no FilePreview view on stack', () => {
      expect(chatPortalSelectors.previewFileId(createState())).toBeUndefined();
    });

    it('should return the fileId when FilePreview view is on stack', () => {
      const state = createState({
        portalStack: [
          { type: PortalViewType.FilePreview, file: { fileId: 'file-id', chunkText: 'chunk' } },
        ],
      });
      expect(chatPortalSelectors.previewFileId(state)).toBe('file-id');
    });
  });

  describe('showLocalFile', () => {
    it('should return false when no LocalFile view on stack', () => {
      expect(chatPortalSelectors.showLocalFile(createState())).toBe(false);
      expect(
        chatPortalSelectors.showLocalFile(
          createState({ portalStack: [{ type: PortalViewType.Notebook }] }),
        ),
      ).toBe(false);
    });

    it('should return true when LocalFile view is on top of stack', () => {
      const state = createState({
        portalStack: [{ type: PortalViewType.LocalFile }],
      });
      expect(chatPortalSelectors.showLocalFile(state)).toBe(true);
    });
  });

  describe('openLocalFiles scope filter', () => {
    // Regression: sandbox tabs open with `workingDirectory: ''`, so the cwd
    // filter of a project-scoped topic dropped them and the portal cleared
    // right after opening. They are scoped by their sandbox topic instead.
    it('keeps sandbox tabs of the active topic visible in a cwd-scoped topic', () => {
      const state = createState({
        ...createTopicState('topic-a', { 'topic-a': '/project-a' }),
        openLocalFiles: [
          { filePath: '/project-a/a.ts', workingDirectory: '/project-a' },
          { filePath: '/work/notes.md', sandboxTopicId: 'topic-a', workingDirectory: '' },
          { filePath: '/work/other.md', sandboxTopicId: 'topic-b', workingDirectory: '' },
        ],
      } as Partial<ChatStoreState>);

      expect(chatPortalSelectors.openLocalFiles(state).map((file) => file.filePath)).toEqual([
        '/project-a/a.ts',
        '/work/notes.md',
      ]);
    });
  });

  describe('isCurrentLocalFileRemote', () => {
    it.each([
      ['local', {}, false],
      ['remote device', { deviceId: 'remote-device' }, true],
      ['cloud sandbox', { sandboxTopicId: 'topic-a' }, true],
    ])('identifies a %s file', (_label, source, expected) => {
      const params = { filePath: '/work/index.html', workingDirectory: '', ...source };
      const file = { ...params, id: createLocalFileTabId(params) };
      const state = createState({
        activeLocalFilePath: file.filePath,
        activeTopicId: 'topic-a',
        openLocalFiles: [file],
      });
      expect(chatPortalSelectors.isCurrentLocalFileRemote(state)).toBe(expected);
    });

    it('follows the active tab when local and remote files share the same path', () => {
      const localParams = { filePath: '/work/index.html', workingDirectory: '/work' };
      const remoteParams = { ...localParams, deviceId: 'remote-device' };
      const local = { ...localParams, id: createLocalFileTabId(localParams) };
      const remote = { ...remoteParams, id: createLocalFileTabId(remoteParams) };
      const state = createState({
        activeLocalFileId: createLocalFileTabId(remote),
        openLocalFiles: [local, remote],
      });
      expect(chatPortalSelectors.isCurrentLocalFileRemote(state)).toBe(true);
      state.activeLocalFileId = createLocalFileTabId(local);
      expect(chatPortalSelectors.isCurrentLocalFileRemote(state)).toBe(false);
    });
  });

  describe('currentLocalFile', () => {
    it('should return undefined when activeLocalFilePath is undefined', () => {
      expect(chatPortalSelectors.currentLocalFile(createState())).toBeUndefined();
    });

    it('should return the active file entry from openLocalFiles', () => {
      const state = createState({
        activeLocalFilePath: '/path/to/file.ts',
        openLocalFiles: [{ filePath: '/path/to/file.ts', workingDirectory: '/path/to' }],
      } as Partial<ChatStoreState>);
      expect(chatPortalSelectors.currentLocalFile(state)).toEqual({
        filePath: '/path/to/file.ts',
        workingDirectory: '/path/to',
      });
    });

    it('should preserve device context on the active file entry', () => {
      const state = createState({
        activeLocalFileId: localFileTabId({
          deviceId: 'device-1',
          filePath: '/path/to/file.ts',
          workingDirectory: '/path/to',
        }),
        activeLocalFilePath: '/path/to/file.ts',
        openLocalFiles: [
          {
            deviceId: 'device-1',
            filePath: '/path/to/file.ts',
            id: localFileTabId({
              deviceId: 'device-1',
              filePath: '/path/to/file.ts',
              workingDirectory: '/path/to',
            }),
            workingDirectory: '/path/to',
          },
        ],
      } as Partial<ChatStoreState>);

      expect(chatPortalSelectors.currentLocalFile(state)).toEqual({
        deviceId: 'device-1',
        filePath: '/path/to/file.ts',
        id: localFileTabId({
          deviceId: 'device-1',
          filePath: '/path/to/file.ts',
          workingDirectory: '/path/to',
        }),
        workingDirectory: '/path/to',
      });
    });

    it('should use activeLocalFileId when multiple tabs share the same filePath', () => {
      const localId = localFileTabId({
        filePath: '/path/to/file.ts',
        workingDirectory: '/local',
      });
      const remoteId = localFileTabId({
        deviceId: 'device-1',
        filePath: '/path/to/file.ts',
        workingDirectory: '/remote',
      });
      const state = createState({
        activeLocalFileId: remoteId,
        activeLocalFilePath: '/path/to/file.ts',
        openLocalFiles: [
          { filePath: '/path/to/file.ts', id: localId, workingDirectory: '/local' },
          {
            deviceId: 'device-1',
            filePath: '/path/to/file.ts',
            id: remoteId,
            workingDirectory: '/remote',
          },
        ],
      } as Partial<ChatStoreState>);

      expect(chatPortalSelectors.currentLocalFile(state)).toEqual({
        deviceId: 'device-1',
        filePath: '/path/to/file.ts',
        id: remoteId,
        workingDirectory: '/remote',
      });
    });

    it('should return undefined when activeLocalFilePath is not in openLocalFiles', () => {
      const state = createState({
        activeLocalFilePath: '/path/to/other.ts',
        openLocalFiles: [{ filePath: '/path/to/file.ts', workingDirectory: '/path/to' }],
      } as Partial<ChatStoreState>);
      expect(chatPortalSelectors.currentLocalFile(state)).toBeUndefined();
    });

    it('should restore the active local file for the current topic working directory', () => {
      const projectAActiveId = localFileTabId({
        filePath: '/project-a/b.ts',
        workingDirectory: '/project-a',
      });
      const projectBActiveId = localFileTabId({
        filePath: '/project-b/c.ts',
        workingDirectory: '/project-b',
      });
      const state = createState({
        ...createTopicState('topic-a', {
          'topic-a': '/project-a',
          'topic-b': '/project-b',
        }),
        activeLocalFileId: projectBActiveId,
        activeLocalFileIdsByScope: {
          [createLocalFileScopeKey('/project-a')]: projectAActiveId,
          [createLocalFileScopeKey('/project-b')]: projectBActiveId,
        },
        activeLocalFilePath: '/project-b/c.ts',
        openLocalFiles: [
          { filePath: '/project-a/a.ts', workingDirectory: '/project-a' },
          { filePath: '/project-a/b.ts', id: projectAActiveId, workingDirectory: '/project-a' },
          { filePath: '/project-b/c.ts', id: projectBActiveId, workingDirectory: '/project-b' },
        ],
      } as Partial<ChatStoreState>);

      expect(chatPortalSelectors.currentLocalFile(state)).toEqual({
        filePath: '/project-a/b.ts',
        id: projectAActiveId,
        workingDirectory: '/project-a',
      });
    });
  });

  describe('localFilePath', () => {
    it('should return undefined when no active file', () => {
      expect(chatPortalSelectors.localFilePath(createState())).toBeUndefined();
    });

    it('should return the filePath of the active tab', () => {
      const state = createState({
        activeLocalFilePath: '/path/to/file.ts',
        openLocalFiles: [{ filePath: '/path/to/file.ts', workingDirectory: '/path/to' }],
      } as Partial<ChatStoreState>);
      expect(chatPortalSelectors.localFilePath(state)).toBe('/path/to/file.ts');
    });
  });

  describe('localFileWorkingDirectory', () => {
    it('should return undefined when no active file', () => {
      expect(chatPortalSelectors.localFileWorkingDirectory(createState())).toBeUndefined();
    });

    it('should return the workingDirectory of the active tab', () => {
      const state = createState({
        activeLocalFilePath: '/path/to/file.ts',
        openLocalFiles: [{ filePath: '/path/to/file.ts', workingDirectory: '/path/to' }],
      } as Partial<ChatStoreState>);
      expect(chatPortalSelectors.localFileWorkingDirectory(state)).toBe('/path/to');
    });
  });

  describe('openLocalFiles', () => {
    it('should return empty array when openLocalFiles is empty', () => {
      const state = createState({ openLocalFiles: [] } as Partial<ChatStoreState>);
      expect(chatPortalSelectors.openLocalFiles(state)).toEqual([]);
    });

    it('should return the openLocalFiles array', () => {
      const files = [
        { filePath: '/path/a.ts', workingDirectory: '/path' },
        { filePath: '/path/b.ts', workingDirectory: '/path' },
      ];
      const state = createState({ openLocalFiles: files } as Partial<ChatStoreState>);
      expect(chatPortalSelectors.openLocalFiles(state)).toEqual(files);
    });

    it('should only return files from the current topic working directory', () => {
      const state = createState({
        ...createTopicState('topic-b', {
          'topic-a': '/project-a',
          'topic-b': '/project-b',
        }),
        openLocalFiles: [
          { filePath: '/project-a/a.ts', workingDirectory: '/project-a' },
          { filePath: '/project-b/b.ts', workingDirectory: '/project-b' },
        ],
      } as Partial<ChatStoreState>);

      expect(chatPortalSelectors.openLocalFiles(state)).toEqual([
        { filePath: '/project-b/b.ts', workingDirectory: '/project-b' },
      ]);
    });

    it('should keep user-approved external preview files visible across topic scopes', () => {
      const externalFile = {
        allowExternalFilePreview: true,
        filePath: '/tmp/worktree-switcher-demo.html',
        workingDirectory: '/tmp',
      };
      const state = createState({
        ...createTopicState('topic-b', {
          'topic-a': '/project-a',
          'topic-b': '/project-b',
        }),
        openLocalFiles: [
          { filePath: '/project-a/a.ts', workingDirectory: '/project-a' },
          { filePath: '/project-b/b.ts', workingDirectory: '/project-b' },
          externalFile,
        ],
      } as Partial<ChatStoreState>);

      expect(chatPortalSelectors.openLocalFiles(state)).toEqual([
        { filePath: '/project-b/b.ts', workingDirectory: '/project-b' },
        externalFile,
      ]);
    });
  });

  describe('activeLocalFilePath', () => {
    it('should return undefined when no active file', () => {
      expect(chatPortalSelectors.activeLocalFilePath(createState())).toBeUndefined();
    });

    it('should return the activeLocalFilePath', () => {
      const state = createState({
        activeLocalFilePath: '/path/a.ts',
      } as Partial<ChatStoreState>);
      expect(chatPortalSelectors.activeLocalFilePath(state)).toBe('/path/a.ts');
    });

    it('should not leak the previous project active path into a topic with no open files', () => {
      const state = createState({
        ...createTopicState('topic-b', {
          'topic-a': '/project-a',
          'topic-b': '/project-b',
        }),
        activeLocalFilePath: '/project-a/a.ts',
        openLocalFiles: [{ filePath: '/project-a/a.ts', workingDirectory: '/project-a' }],
      } as Partial<ChatStoreState>);

      expect(chatPortalSelectors.openLocalFiles(state)).toEqual([]);
      expect(chatPortalSelectors.activeLocalFilePath(state)).toBeUndefined();
      expect(chatPortalSelectors.currentLocalFile(state)).toBeUndefined();
    });
  });

  describe('activeLocalFileId', () => {
    it('should derive an id from the active file path for legacy state', () => {
      const state = createState({
        activeLocalFilePath: '/path/a.ts',
        openLocalFiles: [
          {
            filePath: '/path/a.ts',
            id: localFileTabId({ filePath: '/path/a.ts', workingDirectory: '/path' }),
            workingDirectory: '/path',
          },
        ],
      } as Partial<ChatStoreState>);

      expect(chatPortalSelectors.activeLocalFileId(state)).toBe(
        localFileTabId({ filePath: '/path/a.ts', workingDirectory: '/path' }),
      );
    });
  });

  describe('artifactMessageContent', () => {
    it('should return empty string when message not found', () => {
      const state = createState();
      expect(chatPortalSelectors.artifactMessageContent('non-existent-id')(state)).toBe('');
    });

    it('should return message content when message exists', () => {
      const messageContent = 'Test message content';
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: messageContent,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.artifactMessageContent('test-id')(state)).toBe(messageContent);
    });
  });

  describe('artifactCode', () => {
    it('should return empty string when no artifact tag found', () => {
      const state = createState({
        messagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: 'No artifact tag here',
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.artifactCode('test-id')(state)).toBe('');
    });

    it('should extract content from artifact tag', () => {
      const artifactContent = 'Test artifact content';
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: `<lobeArtifact type="text">${artifactContent}</lobeArtifact>`,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.artifactCode('test-id')(state)).toBe(artifactContent);
    });

    it('should remove markdown code block wrapping HTML content', () => {
      const htmlContent = `<!DOCTYPE html>
<html>
<head>
  <title>Test</title>
</head>
<body>
  <div>Test content</div>
</body>
</html>`;
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: `<lobeArtifact type="text/html">
\`\`\`html
${htmlContent}
\`\`\`
</lobeArtifact>`,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.artifactCode('test-id')(state)).toBe(htmlContent);
    });

    it('should remove an opening markdown code fence while the artifact streams', () => {
      const htmlContent = `<!DOCTYPE html>
<html>
<body>
  <div>Streaming content</div>`;
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: `<lobeArtifact type="text/html">
\`\`\`html
${htmlContent}`,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.artifactCode('test-id')(state)).toBe(htmlContent);
    });

    it('should extract specific artifact content by identifier', () => {
      const content1 = 'First artifact content';
      const content2 = 'Second artifact content';
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: `<lobeArtifact identifier="first" type="text">${content1}</lobeArtifact>\n\n<lobeArtifact identifier="second" type="text">${content2}</lobeArtifact>`,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.artifactCode('test-id', 'first')(state)).toBe(content1);
      expect(chatPortalSelectors.artifactCode('test-id', 'second')(state)).toBe(content2);
    });

    it('should return empty string for non-existent identifier', () => {
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: `<lobeArtifact identifier="real" type="text">Real content</lobeArtifact>`,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.artifactCode('test-id', 'nonexistent')(state)).toBe('');
    });

    it('should extract content from unclosed artifact by identifier', () => {
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: `<lobeArtifact identifier="done" type="text">Done</lobeArtifact>\n\n<lobeArtifact identifier="wip" type="text">Still generating...`,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.artifactCode('test-id', 'done')(state)).toBe('Done');
      expect(chatPortalSelectors.artifactCode('test-id', 'wip')(state)).toBe('Still generating...');
    });

    it('should handle identifiers with regex special characters', () => {
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: `<lobeArtifact identifier="test+id(1)[2]" type="text">Special content</lobeArtifact>`,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.artifactCode('test-id', 'test+id(1)[2]')(state)).toBe(
        'Special content',
      );
      expect(chatPortalSelectors.isArtifactTagClosed('test-id', 'test+id(1)[2]')(state)).toBe(true);
    });

    it('should return first artifact content when no identifier provided (backward compat)', () => {
      const content1 = 'First';
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: `<lobeArtifact identifier="a" type="text">${content1}</lobeArtifact>\n\n<lobeArtifact identifier="b" type="text">Second</lobeArtifact>`,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.artifactCode('test-id')(state)).toBe(content1);
    });
  });

  describe('isArtifactTagClosed', () => {
    it('should return false for unclosed artifact tag', () => {
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: '<lobeArtifact type="text">Test content',
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.isArtifactTagClosed('test-id')(state)).toBe(false);
    });

    it('should return true for closed artifact tag', () => {
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: '<lobeArtifact type="text">Test content</lobeArtifact>',
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.isArtifactTagClosed('test-id')(state)).toBe(true);
    });

    it('should return false when no artifact tag exists', () => {
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: 'No artifact tag here',
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.isArtifactTagClosed('test-id')(state)).toBe(false);
    });

    it('should check specific artifact by identifier when both artifacts are closed', () => {
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content:
                '<lobeArtifact identifier="a" type="text">A</lobeArtifact>\n\n<lobeArtifact identifier="b" type="text">B</lobeArtifact>',
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.isArtifactTagClosed('test-id', 'a')(state)).toBe(true);
      expect(chatPortalSelectors.isArtifactTagClosed('test-id', 'b')(state)).toBe(true);
    });

    it('should return false for non-existent identifier', () => {
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content: '<lobeArtifact identifier="exists" type="text">Content</lobeArtifact>',
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      expect(chatPortalSelectors.isArtifactTagClosed('test-id', 'nonexistent')(state)).toBe(false);
    });

    it('should check specific artifact by identifier when first is closed but second is not', () => {
      const state = createState({
        dbMessagesMap: {
          'test-id_null': [
            {
              id: 'test-id',
              content:
                '<lobeArtifact identifier="done" type="text">Content 1</lobeArtifact>\n\n<lobeArtifact identifier="generating" type="text">Content 2 still going',
              createdAt: Date.now(),
              updatedAt: Date.now(),
              role: 'user',
              sessionId: 'test-id',
            } as UIChatMessage,
          ],
        },
      });
      // Without identifier, returns true because first artifact is closed
      expect(chatPortalSelectors.isArtifactTagClosed('test-id')(state)).toBe(true);
      // With identifier, correctly distinguishes between closed and unclosed
      expect(chatPortalSelectors.isArtifactTagClosed('test-id', 'done')(state)).toBe(true);
      expect(chatPortalSelectors.isArtifactTagClosed('test-id', 'generating')(state)).toBe(false);
    });
  });
});

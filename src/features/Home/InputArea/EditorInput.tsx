import { ActionIcon, Flexbox, Tooltip } from '@lobehub/ui';
import { PlusIcon } from 'lucide-react';
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { DroppedLocalPath, FolderUnsupportedReason } from '@/components/DragUploadZone';
import SafeBoundary from '@/components/ErrorBoundary';
import {
  type ActionKeys,
  type ChatInputEditor,
  ChatInputProvider,
  DesktopChatInput,
  type SendButtonHandler,
} from '@/features/ChatInput';
import ActionBar from '@/features/ChatInput/ActionBar';
import DeviceSwitcher from '@/features/ChatInput/ControlBar/DeviceSwitcher';
import { resolveControlBarView } from '@/features/ChatInput/ControlBar/resolveControlBarView';
import { useStagedProjectDirectoryId } from '@/features/ChatInput/ControlBar/useProjectTopicDirectory';
import { useWorkspaceSurface } from '@/features/ChatInput/ControlBar/useWorkspaceSurface';
import WorkingDirectoryPicker from '@/features/ChatInput/ControlBar/WorkingDirectoryPicker';
import { useChatInputResourceAccess } from '@/features/ChatInput/hooks/useChatInputResourceAccess';
import { useEffectiveAgentMode } from '@/features/ChatInput/hooks/useEffectiveAgentMode';
import { insertLocalPathTags } from '@/features/ChatInput/InputEditor/insertLocalFileTags';
import { useLocalPathReference } from '@/features/Conversation/useLocalPathReference';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { useHomeStore } from '@/store/home';
import { useDensity } from '@/styles/density';
import { densityVars } from '@/styles/densityVars';

import { useFocusHomeComposer } from '../composerFocus';
import { HOME_INPUT_METRICS, HOME_UPLOAD_CONTEXT_KEY } from './constants';
import DeviceSelectSkeleton from './DeviceSelectSkeleton';
import { attachHomeDraft } from './homeDraft';
import { resolveHomeWorkingDirectoryState } from './resolveHomeWorkingDirectoryState';

// Home starts a new conversation, so its `+` carries only the rows that act on
// the message itself (see `LauncherPlus`).
const leftActions: ActionKeys[] = ['launcherPlus'];
const rightActions: ActionKeys[] = ['model'];

/** Clearance from the container edge to the round controls sitting in its corners. */
const ACTION_BAR_INSET = 8;

const HomeWorkingDirectorySelect = ({ agentId }: { agentId: string }) => {
  const { t } = useTranslation(['device', 'setting']);
  const { canConfigureResource, canUseResource } = useChatInputResourceAccess();
  const isHetero = useAgentStore(agentByIdSelectors.isAgentHeterogeneousById(agentId));
  const surfaces = useWorkspaceSurface(agentId, isHetero);
  const stagedDirectoryId = useStagedProjectDirectoryId(agentId);

  const view = resolveHomeWorkingDirectoryState({
    canConfigureResource,
    stagedDirectoryId,
    surfaces,
  });

  if (view === 'hidden') return null;

  const picker = (
    <SafeBoundary minHeight={22} resetKeys={[agentId]}>
      <WorkingDirectoryPicker
        agentId={agentId}
        emptyLabel={t('workingDirectory.selectFolder', { ns: 'device' })}
      />
    </SafeBoundary>
  );

  if (view === 'interactive') return picker;

  return (
    <Tooltip
      title={t(
        canUseResource ? 'permission.accessTag.useOnlyTip' : 'permission.accessTag.viewOnlyTip',
        { ns: 'setting' },
      )}
    >
      <div style={{ alignItems: 'center', display: 'flex', gap: 4 }}>
        <div
          style={{
            alignItems: 'center',
            display: 'flex',
            gap: 4,
            opacity: 0.5,
            pointerEvents: 'none',
          }}
        >
          {picker}
        </div>
      </div>
    </Tooltip>
  );
};

/**
 * Where the run started from Home executes — device plus working directory
 * when the resolved target has a browsable filesystem (local desktop or a
 * bound remote device). It is the same execution-target choice the agent's own
 * conversation shows, without the full git/PR chrome, so Home stays lightweight.
 *
 * Gated like the conversation control bar: a pending access or config check
 * holds the chip's place, and an agent in chat mode runs nowhere, so it has no
 * device or directory to pick. Lives in this file because it is the lazily
 * loaded editor entry, the one Home module allowed to reach into ChatInput.
 */
const ExecutionEnvironmentControlsInner = ({ agentId = '' }: { agentId?: string }) => {
  const { canShowControls, isAccessLoading } = useChatInputResourceAccess();
  const isAgentConfigLoading = useAgentStore((s) =>
    agentByIdSelectors.isAgentConfigLoadingById(agentId)(s),
  );
  const { isAgentRuntimeMode, isPreferenceLoading } = useEffectiveAgentMode(agentId);

  const view = resolveControlBarView({
    agentId,
    canShowControls,
    isAccessLoading,
    isAgentConfigLoading,
    isPreferenceLoading,
  });

  if (view === 'hidden') return null;
  if (view === 'skeleton') return <DeviceSelectSkeleton />;
  if (!isAgentRuntimeMode) return null;

  // The composer sits near the top of Home, so menus open downward like the
  // `+` menu beside them.
  return (
    <>
      <DeviceSwitcher agentId={agentId} placement={'bottomLeft'} />
      <HomeWorkingDirectorySelect agentId={agentId} />
    </>
  );
};

const ExecutionEnvironmentControls = ({ agentId = '' }: { agentId?: string }) => (
  <SafeBoundary minHeight={22} resetKeys={[agentId]}>
    <ExecutionEnvironmentControlsInner agentId={agentId} />
  </SafeBoundary>
);

export interface HomeEditorInputProps {
  agentId?: string;
  contextSelectionKey: string;
  initialValue: string;
  isAgentConfigLoading: boolean;
  loading: boolean;
  /**
   * Publishes a local-path drop handler bound to this mounted Home editor when
   * the active Home chat can read local paths, or `null` while unavailable /
   * unmounted. Kept inside `EditorInput` so Home's eager shell never imports
   * `ChatInput` / Lexical and never drops tags onto a fallback or stale editor.
   */
  onFolderUnsupportedReasonChange?: (reason: FolderUnsupportedReason | undefined) => void;
  onLocalPathHandlerChange?: (handler: ((paths: DroppedLocalPath[]) => void) | null) => void;
  onValueChange: (value: string) => void;
  placeholder?: ReactNode;
  send: SendButtonHandler;
}

const HomeEditorInput = memo<HomeEditorInputProps>(
  ({
    agentId,
    contextSelectionKey,
    initialValue,
    isAgentConfigLoading,
    loading,
    onFolderUnsupportedReasonChange,
    onLocalPathHandlerChange,
    onValueChange,
    placeholder,
    send,
  }) => {
    const editorRef = useRef<ChatInputEditor | null>(null);
    const [mountedEditor, setMountedEditor] = useState<ChatInputEditor | null>(null);
    useFocusHomeComposer(editorRef);
    useEffect(() => {
      const editor = mountedEditor?.instance?.getLexicalEditor();
      if (editor) return attachHomeDraft(editor);
    }, [mountedEditor]);

    const inputActiveMode = useHomeStore((s) => s.inputActiveMode);
    const {
      enableLocalPathReference: agentCanReferenceLocalPaths,
      folderUnsupportedReason: agentFolderUnsupportedReason,
    } = useLocalPathReference(agentId ?? '', null);
    const canInsertLocalPaths =
      !inputActiveMode && !!agentId && agentCanReferenceLocalPaths && !!mountedEditor?.instance;
    const folderUnsupportedReason =
      !inputActiveMode && !!agentId ? agentFolderUnsupportedReason : undefined;

    const handleHomeLocalPaths = useCallback((paths: DroppedLocalPath[]) => {
      const instance = editorRef.current?.instance;
      if (!instance) return;
      insertLocalPathTags(instance, paths);
    }, []);

    useEffect(() => {
      onLocalPathHandlerChange?.(canInsertLocalPaths ? handleHomeLocalPaths : null);
      return () => {
        onLocalPathHandlerChange?.(null);
      };
    }, [canInsertLocalPaths, handleHomeLocalPaths, onLocalPathHandlerChange]);

    useEffect(() => {
      onFolderUnsupportedReasonChange?.(folderUnsupportedReason);
      return () => {
        onFolderUnsupportedReasonChange?.(undefined);
      };
    }, [folderUnsupportedReason, onFolderUnsupportedReasonChange]);
    const { density } = useDensity();
    const { bodyHeight, radius, sendButtonSize } = HOME_INPUT_METRICS[density];
    const inputContainerProps = useMemo(
      () => ({
        minHeight: bodyHeight,
        resize: false,
        // Inset the text by the density's content gap, like the loading
        // fallback and the header above, instead of the editor's fixed 12px.
        styles: { body: { paddingInline: densityVars.contentGap } },
        style: {
          borderRadius: radius,
          boxShadow: '0 1px 2px rgba(0,0,0,.03), 0 12px 32px rgba(0,0,0,.04)',
        },
      }),
      [bodyHeight, radius],
    );

    const actionBarStyle = useMemo(
      () => ({
        paddingBlockEnd: ACTION_BAR_INSET,
        paddingInline: ACTION_BAR_INSET,
      }),
      [],
    );

    const handleChatInputEditorRef = useCallback((instance: ChatInputEditor | null) => {
      editorRef.current = instance;
      setMountedEditor((prev) => (prev === instance ? prev : instance));
      if (!instance) return;
      useChatStore.setState({ mainInputEditor: instance });
    }, []);

    return (
      <ChatInputProvider
        agentId={agentId}
        allowExpand={false}
        chatInputEditorRef={handleChatInputEditorRef}
        contextSelectionKey={contextSelectionKey}
        leftActions={leftActions}
        rightActions={rightActions}
        slashPlacement="bottom"
        // Every Home send opens a new conversation, so this composer has no
        // topic. `null` keeps its device, model and directory controls off the
        // global active topic, which belongs to whichever conversation set it,
        // not to the one this send creates.
        topicId={null}
        uploadContextKey={HOME_UPLOAD_CONTEXT_KEY}
        sendButtonProps={{
          disabled: loading || isAgentConfigLoading,
          generating: loading,
          onStop: () => {},
          shape: 'round',
          size: sendButtonSize,
        }}
        onMarkdownContentChange={onValueChange}
        onSend={send}
      >
        <DesktopChatInput
          actionBarStyle={actionBarStyle}
          dropdownPlacement="bottomLeft"
          initialContent={initialValue}
          inputContainerProps={inputContainerProps}
          placeholder={placeholder}
          showControlBar={false}
          leftContent={
            <Flexbox horizontal align={'center'} gap={4}>
              {isAgentConfigLoading ? (
                <ActionIcon disabled icon={PlusIcon} size={'small'} />
              ) : (
                <ActionBar disableCollapse dropdownPlacement="bottomLeft" />
              )}
              <ExecutionEnvironmentControls agentId={agentId} />
            </Flexbox>
          }
        />
      </ChatInputProvider>
    );
  },
);

HomeEditorInput.displayName = 'HomeEditorInput';

export default HomeEditorInput;

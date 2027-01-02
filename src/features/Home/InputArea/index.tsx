import { Flexbox } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type DroppedLocalPath,
  type FolderUnsupportedReason,
  useUploadFiles,
} from '@/components/DragUploadZone';
import { useHomeDailyBrief } from '@/hooks/useHomeDailyBrief';
import { useInitAgentConfig } from '@/hooks/useInitAgentConfig';
import { preloadRegisteredRoute } from '@/spa/router/routePreloadRegistry';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useDensity } from '@/styles/density';

import { HOME_COMPOSER_ATTRIBUTE } from '../composerHandoff';
import { HOME_NEW_MODELS_BANNER_ID, NewModelShortcuts } from '../NewModelShortcuts';
import { HOME_INPUT_METRICS, HOME_UPLOAD_CONTEXT_KEY } from './constants';
import { EditorSlot } from './EditorSlot';
import { stripMarkdownLinks } from './hintFormat';
import { InputBannerQueue, InputBannerSegment } from './InputBanner';
import InputDragUpload from './InputDragUpload';
import { useSend } from './useSend';

const COMPACT = ':is(html[data-density="compact"] *)';

// The metrics live in ./constants, which StyleX cannot read at build time, so
// they arrive as dynamic values; density still switches them in CSS.
const styles = stylex.create({
  inputSlot: (looseMinHeight: string, compactMinHeight: string) => ({
    width: '100%',
    minHeight: { default: looseMinHeight, [COMPACT]: compactMinHeight },
  }),
});

interface InputAreaProps {
  inputValue: string;
  onInputValueChange: (value: string) => void;
}

const InputArea = ({ inputValue, onInputValueChange }: InputAreaProps) => {
  const { t } = useTranslation('home');
  const { density } = useDensity();
  const { agentId, contextSelectionKey, loading, send } = useSend();
  // Mount the config sync so `internal_refreshAgentConfig`'s revalidation has
  // a listener after toggleFile / toggleKnowledgeBase — otherwise the Library
  // submenu doesn't reflect server-side toggles. Pass `agentId` explicitly so
  // AgentSelect switches refetch too.
  useInitAgentConfig(agentId);
  // Use the "config absent from agentMap" loading shape (same as Memory /
  // Search / History) instead of SWR's `isLoading`, which would flash on
  // every mount-time revalidation even when inbox data is already cached.
  const isAgentConfigLoading = useAgentStore((s) =>
    agentByIdSelectors.isAgentConfigLoadingById(agentId ?? '')(s),
  );
  // Wait for the persisted status to hydrate so users who already dismissed
  // the banner never see it flash on mount.
  const isStatusInit = useGlobalStore(systemStatusSelectors.isStatusInit);
  const chatInputRef = useRef<HTMLDivElement>(null);
  // A send opens the conversation in place at `/topic`; have its chunk ready so the
  // composer's slide starts from a mounted page, not a skeleton.
  useEffect(() => {
    void preloadRegisteredRoute('topic');
  }, []);

  const showInputBanners = isStatusInit;

  // Get agent's model info for vision support check. Falls back to an empty
  // id while the agent id resolves; the selectors return DEFAULT_MODEL /
  // DEFAULT_PROVIDER for unknown ids.
  const resolvedAgentId = agentId ?? '';
  const model = useAgentStore((s) => agentByIdSelectors.getAgentModelById(resolvedAgentId)(s));
  const provider = useAgentStore((s) =>
    agentByIdSelectors.getAgentModelProviderById(resolvedAgentId)(s),
  );
  const { canUploadImage, handleUploadFiles } = useUploadFiles({
    agentId: resolvedAgentId,
    contextKey: HOME_UPLOAD_CONTEXT_KEY,
    model,
    provider,
  });
  // Provided by `EditorInput` only once the Home editor itself is mounted and
  // the current Home chat can read local paths, so drops never silently hit
  // `InputFallback` or a stale chat editor.
  const [localPathHandler, setLocalPathHandler] = useState<
    ((paths: DroppedLocalPath[]) => void) | null
  >(null);
  const [folderUnsupportedReason, setFolderUnsupportedReason] = useState<
    FolderUnsupportedReason | undefined
  >(undefined);
  const handleLocalPathHandlerChange = useCallback(
    (handler: ((paths: DroppedLocalPath[]) => void) | null) => {
      setLocalPathHandler(() => handler);
    },
    [],
  );
  const enableLocalPathReference = !!localPathHandler;

  // Daily-generated input hint paired with the fixed Home greeting.
  const { currentPair } = useHomeDailyBrief();
  const dailyHint = currentPair?.hint ? stripMarkdownLinks(currentPair.hint) : undefined;
  const placeholder = dailyHint || t('dashboard.placeholder.chat');

  const editorSlot = (
    <div
      {...{ [HOME_COMPOSER_ATTRIBUTE]: '' }}
      {...stylex.props(
        styles.inputSlot(
          `${HOME_INPUT_METRICS.loose.reservedHeight}px`,
          `${HOME_INPUT_METRICS.compact.reservedHeight}px`,
        ),
      )}
    >
      <EditorSlot
        agentId={agentId}
        contextSelectionKey={contextSelectionKey}
        initialValue={inputValue}
        isAgentConfigLoading={isAgentConfigLoading}
        loading={loading}
        placeholder={placeholder}
        send={send}
        onFolderUnsupportedReasonChange={setFolderUnsupportedReason}
        onLocalPathHandlerChange={handleLocalPathHandlerChange}
        onValueChange={onInputValueChange}
      />
    </div>
  );

  return (
    <Flexbox>
      <Flexbox ref={chatInputRef}>
        <InputDragUpload
          enableLocalPathReference={enableLocalPathReference}
          folderUnsupportedReason={folderUnsupportedReason}
          radius={HOME_INPUT_METRICS[density].radius}
          style={{ position: 'relative', zIndex: 1 }}
          uploadImagesDirectly={canUploadImage}
          onLocalPaths={localPathHandler ?? undefined}
          onUploadFiles={handleUploadFiles}
        >
          {editorSlot}
        </InputDragUpload>
        {showInputBanners && (
          <InputBannerQueue>
            {/* A marketing slot: shown in every Home layout until dismissed. */}
            <InputBannerSegment dismissId={HOME_NEW_MODELS_BANNER_ID}>
              <NewModelShortcuts />
            </InputBannerSegment>
          </InputBannerQueue>
        )}
      </Flexbox>
    </Flexbox>
  );
};

export default InputArea;
